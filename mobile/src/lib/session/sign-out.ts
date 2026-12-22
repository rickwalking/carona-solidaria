import { dropPendingLink } from '@/lib/linking/pending';
import { forgetAnswers } from '@/lib/notifications/state';
import { queryClient } from '@/lib/query/client';
import { clearStoredCache } from '@/lib/query/persistence';

import { clearCachedMember } from './member-cache';
import { useSessionStore, type SignOutReason } from './store';
import { clearTokens } from './tokens';

/**
 * Ends the session on this device. The screen changes even if storage fails. When the member
 * asks for it, `endSession` tells the server first. The analytics state follows
 * `analyticsAllowed` (`useAnalytics`).
 */
export async function signOut(reason: SignOutReason): Promise<void> {
  const cleared = Promise.all([
    clearTokens(),
    clearCachedMember(),
    clearStoredCache(),
    dropPendingLink(),
    forgetAnswers(),
  ]);
  queryClient.clear();
  useSessionStore.setState({
    status: 'anonymous',
    memberId: null,
    analyticsAllowed: false,
    tokensPresent: false,
    offline: false,
    signOutReason: reason,
    justRestored: false,
  });
  await cleared;
}
