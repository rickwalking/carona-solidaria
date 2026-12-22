import {
  signInWithSso,
  signOut as revokeSession,
  type SignInWithSsoMutationBody,
} from '@/api/generated/endpoints/auth/auth';
import { deleteMe, restoreMe } from '@/api/generated/endpoints/me/me';
import { SignInWithSsoResponse } from '@/api/generated/zod/auth/auth.zod';
import { NetworkError } from '@/api/problem';

import { resolveSession } from './boot';
import { clearCachedMember } from './member-cache';
import { signOut } from './sign-out';
import { useSessionStore, type SignOutReason } from './store';
import { getTokens, saveTokens, sessionEpoch } from './tokens';

export type SsoCredentials = SignInWithSsoMutationBody;

/** How long signing out waits for the server before it goes on without it. */
const REVOKE_PATIENCE_MS = 5_000;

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
 * The member signs out. The server ends the session of this device first, because that needs
 * its token; without an answer the device forgets it anyway. CS-020 adds the push token
 * (`DELETE /me/devices`) here.
 */
export async function endSession(): Promise<void> {
  const startedAt = sessionEpoch();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const patience = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, REVOKE_PATIENCE_MS);
  });
  await Promise.race([revokeSession().catch(() => undefined), patience]);
  clearTimeout(timer);
  await leave('user', startedAt);
}

/** Unless the session ended meanwhile and somebody signed in: that one is not ours to end. */
async function leave(reason: SignOutReason, startedAt: number): Promise<void> {
  if (sessionEpoch() !== startedAt && (await getTokens()) !== null) return;
  await signOut(reason);
}

/** Asks for the deletion of the account. The server ends every session with it. */
export async function deleteAccount(request: RequestInit): Promise<void> {
  const startedAt = sessionEpoch();
  await deleteMe(request);
  await leave('deleted', startedAt);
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
