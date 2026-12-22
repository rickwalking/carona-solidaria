import { create } from 'zustand';

import type { SessionStatus } from './status';

export type SignOutReason = 'user' | 'expired' | 'deleted';

export interface SessionState {
  status: SessionStatus;
  /** Only with a real session. Draws your own figure and separates the caches of members. */
  memberId: string | null;
  /** The member agreed to product analytics. Null until the API said so or not. */
  analyticsAllowed: boolean | null;
  tokensPresent: boolean;
  /** The status came from the device cache, or could not be read, because the API was unreachable. */
  offline: boolean;
  signOutReason: SignOutReason | null;
  /** The member just cancelled the deletion of the account; the next screen says so once. */
  justRestored: boolean;
  /** Bumped when an API answer shows the cached status is stale; `useSessionLifecycle` re-reads `/me`. */
  revalidations: number;
}

/** Holds no token, name or contact, so it is safe in a state snapshot. */
export const initialSessionState: SessionState = {
  status: 'booting',
  memberId: null,
  analyticsAllowed: null,
  tokensPresent: false,
  offline: false,
  signOutReason: null,
  justRestored: false,
  revalidations: 0,
};

export const useSessionStore = create<SessionState>()(() => initialSessionState);

export function requestSessionRevalidation(): void {
  useSessionStore.setState((state) => ({ revalidations: state.revalidations + 1 }));
}
