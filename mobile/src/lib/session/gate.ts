import { useSegments, type Href } from 'expo-router';

import type { SessionStatus } from './status';
import { useSessionStore } from './store';

const HOME = {
  anonymous: '/(auth)/sign-in',
  needs_onboarding: '/(auth)/onboarding/about',
  pending: '/(pending)/awaiting-approval',
  rejected: '/(pending)/not-approved',
  suspended: '/(pending)/suspended',
  deletion_requested: '/(pending)/restore',
  approved: '/(app)/(tabs)/events',
} as const satisfies Record<Exclude<SessionStatus, 'booting'>, Href>;

/** S-65 for a member without the tabs. An approved member has it in the settings. */
const DELETE_ACCOUNT = '/(pending)/delete-account';

/** Where a session status starts. Null while the status is not known yet. */
export function homeFor(status: SessionStatus) {
  return status === 'booting' ? null : HOME[status];
}

function isAllowed(status: Exclude<SessionStatus, 'booting'>, segments: readonly string[]) {
  const [group, screen] = segments;
  const path = `/${segments.join('/')}`;
  switch (status) {
    case 'approved':
      return group === '(app)';
    case 'anonymous':
      return group === '(auth)' && screen !== 'onboarding';
    case 'needs_onboarding':
      return group === '(auth)' && screen === 'onboarding';
    case 'pending':
    case 'rejected':
    case 'suspended':
      return path === HOME[status] || path === DELETE_ACCOUNT;
    default:
      // Who asked for the deletion has exactly one screen.
      return path === HOME[status];
  }
}

/** The redirect a group layout must render, or null when the current route is allowed. */
export function gateRedirect(status: SessionStatus, segments: readonly string[]) {
  if (status === 'booting' || isAllowed(status, segments)) return null;
  return HOME[status];
}

/** Used by every group `_layout.tsx`: the only place that decides who sees what. */
export function useSessionGate() {
  const status = useSessionStore((state) => state.status);
  const segments = useSegments();
  return { ready: status !== 'booting', redirect: gateRedirect(status, segments) };
}
