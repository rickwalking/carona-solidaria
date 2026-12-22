import { useSegments } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useSessionStore } from '@/lib/session/store';

import { setAnalyticsAllowed, track } from './index';

/** Mounted once: follows the consent of the member and records which kind of page is open. */
export function useAnalytics(): void {
  const allowed = useSessionStore((state) => state.analyticsAllowed);
  const route = `/${useSegments().join('/')}`;

  useEffect(() => {
    // Null: not known yet. Nothing is recorded, and nothing is reset either.
    if (allowed === null) return undefined;
    void setAnalyticsAllowed(allowed);
    // Does nothing unless the SDK failed before: a withdrawal must arrive in the end.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void setAnalyticsAllowed(allowed);
    });
    return () => subscription.remove();
  }, [allowed]);

  useEffect(() => {
    track('screen_viewed', { route });
  }, [route]);
}
