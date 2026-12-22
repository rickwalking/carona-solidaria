import { isDevelopmentBuild } from '@/lib/config/development';
import { getEnv } from '@/lib/config/env';

import { memberStatusSchema, type SessionStatus } from './status';

/**
 * Until sign-in exists (CS-015), `MOCK_SESSION=<status>` opens a development build in that
 * session state without an API. Never active in preview or production builds.
 */
export function mockedStatus(): SessionStatus | null {
  const { mockSession } = getEnv();
  if (!isDevelopmentBuild() || mockSession === undefined) return null;
  if (mockSession === 'anonymous') return 'anonymous';
  return memberStatusSchema.parse(mockSession);
}
