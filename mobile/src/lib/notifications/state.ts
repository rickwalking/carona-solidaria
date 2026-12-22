import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';
import { create } from 'zustand';

/** What this member already answered. No name, id or token. */
const answersSchema = z.object({
  /** How often S-81 was shown, and when last. */
  asked: z.int().min(0),
  askedAt: z.number().nullable(),
  /** The system's own question was put. */
  systemAsked: z.boolean(),
  /** The message on "Avisos" that notifications are off was closed. */
  offNoticeClosed: z.boolean(),
});

export type PushAnswers = z.infer<typeof answersSchema>;

export const NO_ANSWERS: PushAnswers = {
  asked: 0,
  askedAt: null,
  systemAsked: false,
  offNoticeClosed: false,
};

/**
 * `askable`: the system would still show its question. Android 13 says "denied" before anybody
 * was asked, so its word alone is not enough.
 */
export type PushPermission = 'granted' | 'askable' | 'denied';

interface PushState {
  /** Null until the phone answered. */
  permission: PushPermission | null;
  /** Null until they were read from the device. */
  answers: PushAnswers | null;
  /** S-81 is on screen. */
  prompting: boolean;
}

const STORAGE_NAME = 'push-prompt.v1';

export const usePushStore = create<PushState>()(() => ({
  permission: null,
  answers: null,
  prompting: false,
}));

let queue: Promise<void> = Promise.resolve();
const enqueue = (work: () => Promise<void>) => {
  queue = queue.then(work).catch(() => undefined);
  return queue;
};

/** Grows at sign-out, so that a late read does not bring back the answers of somebody else. */
let generation = 0;

export async function loadAnswers(): Promise<PushAnswers> {
  const known = usePushStore.getState().answers;
  if (known !== null) return known;
  const startedAt = generation;
  await queue;
  const stored = await AsyncStorage.getItem(STORAGE_NAME).catch(() => null);
  const answers = parseAnswers(stored);
  const now = usePushStore.getState().answers;
  if (now !== null) return now;
  if (generation === startedAt) usePushStore.setState({ answers });
  return answers;
}

function parseAnswers(stored: string | null): PushAnswers {
  try {
    return stored === null ? NO_ANSWERS : answersSchema.parse(JSON.parse(stored));
  } catch {
    return NO_ANSWERS;
  }
}

export async function saveAnswers(changes: Partial<PushAnswers>): Promise<void> {
  const startedAt = generation;
  const answers = { ...(await loadAnswers()), ...changes };
  if (generation !== startedAt) return;
  usePushStore.setState({ answers });
  await enqueue(() => AsyncStorage.setItem(STORAGE_NAME, JSON.stringify(answers)));
}

/** At sign-out: the next person on this phone is asked for themselves. */
export function forgetAnswers(): Promise<void> {
  generation += 1;
  usePushStore.setState({ answers: null, prompting: false });
  return enqueue(() => AsyncStorage.removeItem(STORAGE_NAME));
}
