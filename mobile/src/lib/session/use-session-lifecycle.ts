import { onlineManager } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { resolveSession } from './boot';
import { useSessionStore } from './store';
import { tokensKnown } from './tokens';

/** Mounted once in the root layout: boots the session and keeps the status fresh. */
export function useSessionLifecycle(): void {
  const revalidations = useSessionStore((state) => state.revalidations);

  useEffect(() => {
    void resolveSession();
  }, [revalidations]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      const { status, tokensPresent, offline } = useSessionStore.getState();
      // Approval must land without a push (S-20), and an offline start or a
      // locked keychain must recover.
      const stale = tokensPresent && (status !== 'approved' || offline);
      if (next === 'active' && (stale || !tokensKnown())) void resolveSession();
    });
    const unsubscribe = onlineManager.subscribe((online) => {
      const { tokensPresent, offline } = useSessionStore.getState();
      if (online && tokensPresent && offline) void resolveSession();
    });
    return () => {
      subscription.remove();
      unsubscribe();
    };
  }, []);
}
