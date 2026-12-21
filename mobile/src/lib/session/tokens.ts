import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';

const STORAGE_NAME = 'session.v1';
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

const tokensSchema = z.object({ access: z.string().min(1), refresh: z.string().min(1) });

export type SessionTokens = z.infer<typeof tokensSchema>;

/**
 * The only module that touches secure storage. Both tokens are one item, so a crash can
 * never leave a new access token next to an old refresh token. The memory copy avoids a
 * keychain read per request; `undefined` means "not read yet".
 */
let current: SessionTokens | null | undefined;

/** Changes on every sign-in and sign-out, so late answers of an old session are ignored. */
let epoch = 0;

/** Storage writes run one after the other: a slow save can never land after a clear. */
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

async function readStored(): Promise<SessionTokens | null> {
  try {
    const raw = await SecureStore.getItemAsync(STORAGE_NAME, OPTIONS);
    return raw === null ? null : tokensSchema.parse(JSON.parse(raw));
  } catch {
    // Unreadable (keystore reset, restored backup, old format): the user signs in again.
    await SecureStore.deleteItemAsync(STORAGE_NAME, OPTIONS).catch(() => undefined);
    return null;
  }
}

export async function getTokens(): Promise<SessionTokens | null> {
  if (current !== undefined) return current;
  const startedAt = epoch;
  const stored = await enqueue(readStored);
  if (epoch === startedAt && current === undefined) current = stored;
  return current ?? null;
}

export function sessionEpoch(): number {
  return epoch;
}

/** Starts a new session (sign-in). */
export async function saveTokens(tokens: SessionTokens): Promise<void> {
  epoch += 1;
  current = tokens;
  await enqueue(() => SecureStore.setItemAsync(STORAGE_NAME, JSON.stringify(tokens), OPTIONS));
}

/** Stores rotated tokens of the same session. Returns false if that session already ended. */
export async function rotateTokens(tokens: SessionTokens, startedAt: number): Promise<boolean> {
  if (epoch !== startedAt) return false;
  current = tokens;
  await enqueue(() => SecureStore.setItemAsync(STORAGE_NAME, JSON.stringify(tokens), OPTIONS));
  return epoch === startedAt;
}

export async function clearTokens(): Promise<void> {
  epoch += 1;
  current = null;
  await enqueue(() => SecureStore.deleteItemAsync(STORAGE_NAME, OPTIONS));
}

/** Test helper: forgets the memory copy, as if the app had been restarted. */
export function resetTokenMemory(): void {
  epoch += 1;
  current = undefined;
}
