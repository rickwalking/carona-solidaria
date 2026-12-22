import {
  signInWithSso,
  signOut as revokeSession,
  type SignInWithSsoMutationBody,
} from '@/api/generated/endpoints/auth/auth';
import { deleteMe, restoreMe, withdrawConsent } from '@/api/generated/endpoints/me/me';
import { SignInWithSsoResponse } from '@/api/generated/zod/auth/auth.zod';
import { NetworkError } from '@/api/problem';
import { openDevice, removeDevice } from '@/lib/notifications/device';

import { resolveSession } from './boot';
import { clearCachedMember } from './member-cache';
import { signOut } from './sign-out';
import { useSessionStore, type SignOutReason } from './store';
import { getTokens, saveTokens, sessionEpoch } from './tokens';

export type SsoCredentials = SignInWithSsoMutationBody;

/** How long signing out waits for the server before it goes on without it. */
const SERVER_PATIENCE_MS = 5_000;
/** Of that, for the push token: ending the session matters more, and needs some of the time. */
const DEVICE_PATIENCE_MS = 3_000;

/** Waits for the work or the time, whichever ends first. Never fails. */
async function atMost(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const patience = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work.catch(() => undefined), patience]);
  clearTimeout(timer);
}

/** Grows with every goodbye: one that failed must not register the phone during the next. */
let goodbyes = 0;

/** Trades what Google or Apple gave for a session of ours. `/me` then says where it starts. */
export async function openSession(credentials: SsoCredentials): Promise<void> {
  const session = SignInWithSsoResponse.parse(await signInWithSso(credentials));
  // Of whoever was here before: it must not stand in for this member if `/me` fails.
  await clearCachedMember();
  await saveTokens({ access: session.access_token, refresh: session.refresh_token });
  await resolveSession();
  const { status, offline } = useSessionStore.getState();
  if (status !== 'anonymous') return;
  // The API gave a session, but `/me` did not answer: the member has to hear that.
  throw offline ? new NetworkError('unreachable') : new Error('The new session has no member');
}

/**
 * The member signs out. The server first takes the push token of this phone off the account and
 * then ends the session, because both need the session; without an answer the device forgets it
 * anyway, and turns its pushes off by itself (`forgetDevice`).
 */
export async function endSession(): Promise<void> {
  goodbyes += 1;
  const startedAt = sessionEpoch();
  await atMost(
    SERVER_PATIENCE_MS,
    atMost(DEVICE_PATIENCE_MS, removeDevice()).then(() => revokeSession()),
  );
  await leave('user', startedAt);
}

/** Unless the session ended meanwhile and somebody signed in: that one is not ours to end. */
async function leave(reason: SignOutReason, startedAt: number): Promise<void> {
  if (sessionEpoch() !== startedAt && (await getTokens()) !== null) return;
  await signOut(reason);
}

/**
 * Asks for the deletion of the account. The server ends every session with it, so the push token
 * goes first. If the account stays, so do its pushes.
 */
export async function deleteAccount(request: RequestInit): Promise<void> {
  const mine = ++goodbyes;
  const startedAt = sessionEpoch();
  await atMost(DEVICE_PATIENCE_MS, removeDevice());
  try {
    await deleteMe(request);
  } catch (error) {
    if (sessionEpoch() === startedAt && mine === goodbyes) void openDevice();
    throw error;
  }
  await leave('deleted', startedAt);
}

/**
 * Withdraws the consent that the account rests on. The server suspends it and ends every session,
 * but keeps the push token, so that goes first. If the account stays, so do its pushes.
 */
export async function withdrawMembership(request: RequestInit): Promise<void> {
  const mine = ++goodbyes;
  await atMost(DEVICE_PATIENCE_MS, removeDevice());
  try {
    await withdrawConsent('church_membership', request);
  } catch (error) {
    // Perhaps only the answer was lost: `/me` knows, and only an approved member registers.
    void resolveSession().then(() => {
      if (mine === goodbyes) return openDevice();
    });
    throw error;
  }
}

/** Cancels the deletion. The account gets the status it had before. */
export async function restoreAccount(request: RequestInit): Promise<void> {
  const startedAt = sessionEpoch();
  await restoreMe(request);
  await resolveSession();
  // Signed out meanwhile: the next person here must not read about it.
  if (sessionEpoch() !== startedAt) return;
  // Restored, but `/me` did not answer. Trying again finds that nothing is left to restore.
  if (useSessionStore.getState().status === 'deletion_requested') {
    throw new NetworkError('unreachable');
  }
  useSessionStore.setState({ justRestored: true });
}
