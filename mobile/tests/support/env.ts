import { getEnv } from '@/lib/config/env';

export const API = 'http://api.test';

/** As if the code ran in another kind of build. Returns the way back. */
export function pretendBuild(variant: 'development' | 'preview' | 'production', dev: boolean) {
  const flags = globalThis as unknown as { __DEV__: boolean };
  flags.__DEV__ = dev;
  Object.assign(getEnv(), { variant });
  return () => {
    flags.__DEV__ = true;
    Object.assign(getEnv(), { variant: 'development' });
  };
}
