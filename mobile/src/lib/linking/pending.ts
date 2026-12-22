import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';
import { create } from 'zustand';

import { requestSessionRevalidation, useSessionStore } from '@/lib/session/store';

import { linkTargetSchema, type LinkTarget } from './targets';

const pendingSchema = z.object({
  /** Null: a kind this version does not know. It opens the events. */
  target: linkTargetSchema.nullable(),
  /** The notice to mark as read. */
  noticeId: z.uuid().nullable(),
});

export type PendingLink = z.infer<typeof pendingSchema>;

const STORAGE_NAME = 'pending-link.v1';

interface LinkState {
  link: PendingLink | null;
}

/** The one link that waits for the session gate. `MemberNotifications` opens it. */
export const usePendingLink = create<LinkState>()(() => ({ link: null }));

/** One after the other: a slow write can never land after the removal at sign-out. */
let queue: Promise<void> = Promise.resolve();
const enqueue = (work: () => Promise<void>) => {
  queue = queue.then(work).catch(() => undefined);
  return queue;
};

/** Grows whenever the link is used or dropped, so that a late read does not bring it back. */
let generation = 0;

/**
 * Opens a target now, or once somebody approved is here. It is kept on the device meanwhile,
 * because the approval can take days.
 */
export function openLink(target: LinkTarget | null, noticeId: string | null = null): void {
  if (target?.ref_type === 'member_status') {
    // The session decides where the member belongs, whatever the link says.
    requestSessionRevalidation();
    const { status } = useSessionStore.getState();
    if (status === 'booting') void keepIfFree({ target, noticeId });
    if (status !== 'approved') return;
  }
  generation += 1;
  const link: PendingLink = { target, noticeId };
  usePendingLink.setState({ link });
  if (useSessionStore.getState().status === 'approved') return;
  void enqueue(() => AsyncStorage.setItem(STORAGE_NAME, JSON.stringify(link)));
}

/** Nobody knows yet who is here. A link that already waits matters more than a marked notice. */
function keepIfFree(link: PendingLink): Promise<void> {
  const startedAt = generation;
  return enqueue(async () => {
    const stored = await AsyncStorage.getItem(STORAGE_NAME);
    if (stored !== null || generation !== startedAt) return;
    usePendingLink.setState({ link });
    await AsyncStorage.setItem(STORAGE_NAME, JSON.stringify(link));
  });
}

/** After a restart: the link that was still waiting. */
export async function restorePendingLink(): Promise<void> {
  const startedAt = generation;
  await queue;
  const stored = await AsyncStorage.getItem(STORAGE_NAME).catch(() => null);
  if (stored === null || generation !== startedAt) return;
  const link = parseStored(stored);
  if (link === null) await dropPendingLink();
  else usePendingLink.setState({ link });
}

function parseStored(stored: string): PendingLink | null {
  try {
    return pendingSchema.parse(JSON.parse(stored));
  } catch {
    return null;
  }
}

/** Gives the link out once. */
export function takePendingLink(): PendingLink | null {
  const { link } = usePendingLink.getState();
  if (link !== null) void dropPendingLink();
  return link;
}

/** Also at sign-out: the next person on this phone must not get it. */
export function dropPendingLink(): Promise<void> {
  generation += 1;
  usePendingLink.setState({ link: null });
  return enqueue(() => AsyncStorage.removeItem(STORAGE_NAME));
}
