import { useEffect } from 'react';
import { AppState } from 'react-native';

import { resolveSession } from './boot';
import { useSessionStore } from './store';

/** Mounted once in the root layout: boots the session and keeps the status fresh. */
export function useSessionLifecycle(): void {
  const revalidations = useSessionStore((state) => state.revalidations);

  useEffect(() => {
    void resolveSession();
  }, [revalidations]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      const { status, tokensPresent, offline } = useSessionStore.getState();
      // Approval must land without a push (S-20), and an offline start must recover.
      if (next === 'active' && tokensPresent && (status !== 'approved' || offline)) {
        void resolveSession();
      }
    });
    return () => subscription.remove();
  }, []);
}
