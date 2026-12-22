import { useSegments } from 'expo-router';
import { useEffect } from 'react';

import { useSessionStore } from '@/lib/session/store';

import { setAnalyticsAllowed, track } from './index';

/** Mounted once: follows the consent of the member and records which kind of page is open. */
export function useAnalytics(): void {
  const allowed = useSessionStore((state) => state.analyticsAllowed);
  const route = `/${useSegments().join('/')}`;

  useEffect(() => {
    // Null: not known yet. Nothing is recorded, and nothing is reset either.
    if (allowed !== null) void setAnalyticsAllowed(allowed);
  }, [allowed]);

  useEffect(() => {
    track('screen_viewed', { route });
  }, [route]);
}
