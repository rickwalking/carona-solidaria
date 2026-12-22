import { QueryClient } from '@tanstack/react-query';

import { NetworkError } from '@/api/problem';

import { CACHE_MAX_AGE } from './persistence';

const MAX_READ_RETRIES = 2;

/** Events change rarely; they stay readable for a day without a connection. */
export const EVENTS_POLICY = { staleTime: 5 * 60_000, gcTime: CACHE_MAX_AGE };

/** Rides change with every answer of somebody. A summary of them is stored on the device. */
export const RIDES_POLICY = { staleTime: 30_000, gcTime: CACHE_MAX_AGE };

/** Offers near the member's region. They come from a location, so they are never stored. */
export const NEARBY_POLICY = { staleTime: 60_000, gcTime: 5 * 60_000 };

/** The area only, but it comes from the home of the member: memory only as well. */
export const LOCATION_POLICY = { staleTime: 5 * 60_000, gcTime: 5 * 60_000 };

export const BOOKING_POLICY = { staleTime: 15_000, gcTime: 5 * 60_000 };

/**
 * The contact of the other person of a ride: loaded when the screen opens, forgotten soon after
 * it closes, never stored (EC-T5, ADR 0012). `forgetReveals` ends it earlier.
 */
export const REVEAL_POLICY = {
  // Read again whenever the screen opens, and at no other time.
  staleTime: Infinity,
  refetchOnMount: 'always',
  gcTime: 2 * 60_000,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;
/** Whom the member blocked: memory only. */
export const BLOCKS_POLICY = { staleTime: 30_000, gcTime: 5 * 60_000 };

/** Notices. The first page is stored on the device. */
export const INBOX_POLICY = { staleTime: 30_000, gcTime: CACHE_MAX_AGE };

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
