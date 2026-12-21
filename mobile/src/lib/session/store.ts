import { create } from 'zustand';

import type { SessionStatus } from './status';

export type SignOutReason = 'user' | 'expired';

export interface SessionState {
  status: SessionStatus;
  tokensPresent: boolean;
  /** The status came from the device cache, or could not be read, because the API was unreachable. */
  offline: boolean;
  signOutReason: SignOutReason | null;
  /** Bumped when an API answer shows the cached status is stale; `useSessionLifecycle` re-reads `/me`. */
  revalidations: number;
}

/** Holds no token and no personal data, so it is safe in a state snapshot. */
export const initialSessionState: SessionState = {
  status: 'booting',
  tokensPresent: false,
  offline: false,
  signOutReason: null,
  revalidations: 0,
};

export const useSessionStore = create<SessionState>()(() => initialSessionState);

export function requestSessionRevalidation(): void {
  useSessionStore.setState((state) => ({ revalidations: state.revalidations + 1 }));
}
