import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';

import { memberStatusSchema } from './status';

const cachedMemberSchema = z.object({ status: memberStatusSchema, memberId: z.string().min(1) });

/** What an offline start needs. No name, no contact, and never a token. */
export type CachedMember = z.infer<typeof cachedMemberSchema>;

const STORAGE_NAME = 'session.member.v1';

export async function readCachedMember(): Promise<CachedMember | null> {
  try {
    const stored = await AsyncStorage.getItem(STORAGE_NAME);
    return stored === null ? null : cachedMemberSchema.parse(JSON.parse(stored));
  } catch {
    return null;
  }
}

export async function writeCachedMember({ status, memberId }: CachedMember): Promise<void> {
  const value = JSON.stringify({ status, memberId });
  await AsyncStorage.setItem(STORAGE_NAME, value).catch(() => undefined);
}

export async function clearCachedMember(): Promise<void> {
  await AsyncStorage.removeItem(STORAGE_NAME).catch(() => undefined);
}
