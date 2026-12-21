import AsyncStorage from '@react-native-async-storage/async-storage';

import { memberStatusSchema, type MemberStatus } from './status';

/** Last status seen online, for an offline start. Not personal data, and never a token. */
const STORAGE_NAME = 'session.status.v1';

export async function readCachedStatus(): Promise<MemberStatus | null> {
  try {
    return memberStatusSchema.nullable().parse(await AsyncStorage.getItem(STORAGE_NAME));
  } catch {
    return null;
  }
}

export async function writeCachedStatus(status: MemberStatus): Promise<void> {
  await AsyncStorage.setItem(STORAGE_NAME, status).catch(() => undefined);
}

export async function clearCachedStatus(): Promise<void> {
  await AsyncStorage.removeItem(STORAGE_NAME).catch(() => undefined);
}
