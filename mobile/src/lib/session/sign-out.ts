import { queryClient } from '@/lib/query/client';

import { clearCachedStatus } from './status-cache';
import { useSessionStore, type SignOutReason } from './store';
import { clearTokens } from './tokens';

/**
 * Ends the session on this device. The screen changes even if storage fails. CS-015 adds
 * the server calls (`POST /auth/logout`, `DELETE /me/devices`) in front of this.
 */
export async function signOut(reason: SignOutReason): Promise<void> {
  const cleared = Promise.allSettled([clearTokens(), clearCachedStatus()]);
  queryClient.clear();
  useSessionStore.setState({
    status: 'anonymous',
    tokensPresent: false,
    offline: false,
    signOutReason: reason,
  });
  await cleared;
}
