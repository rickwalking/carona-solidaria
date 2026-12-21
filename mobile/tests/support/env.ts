import { getEnv } from '@/lib/config/env';

export const API = 'http://api.test';

/** `getEnv()` caches one object, so tests change that object. */
export function setMockSession(status: string | undefined): void {
  Object.assign(getEnv(), { mockSession: status });
}
