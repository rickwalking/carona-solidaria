import { saveTokens } from '@/lib/session/tokens';

import { meHandler, server } from './server';

/** This phone has a session of a member in this state. */
export async function signedInAs(status: string, changes: object = {}): Promise<void> {
  await saveTokens({ access: 'a', refresh: 'r' });
  server.use(
    status === 'needs_onboarding'
      ? meHandler('pending', undefined, { needs_onboarding: true, ...changes })
      : meHandler(status, undefined, changes),
  );
}
