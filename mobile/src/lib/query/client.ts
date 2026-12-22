import { QueryClient } from '@tanstack/react-query';

import { NetworkError } from '@/api/problem';

import { CACHE_MAX_AGE } from './persistence';

const MAX_READ_RETRIES = 2;

/** Events change rarely; they stay readable for a day without a connection. */
export const EVENTS_POLICY = { staleTime: 5 * 60_000, gcTime: CACHE_MAX_AGE };

/** Rides change with every answer of somebody. Not stored on the device until CS-019. */
export const RIDES_POLICY = { staleTime: 30_000, gcTime: CACHE_MAX_AGE };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 5 * 60_000,
      retry: (failures, error) => error instanceof NetworkError && failures < MAX_READ_RETRIES,
      // What is on screen may be hours old after a time without a connection.
      refetchOnReconnect: 'always',
    },
    // Offline they fail at once. The default mode would pause them and send them later,
    // when the user no longer expects it (CS-003 plan section 6.4: no offline queue).
    mutations: { networkMode: 'always', retry: false },
  },
});
