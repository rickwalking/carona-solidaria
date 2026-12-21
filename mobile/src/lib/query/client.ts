import { QueryClient } from '@tanstack/react-query';

import { NetworkError } from '@/api/problem';

const MAX_READ_RETRIES = 2;

/** Defaults only; per-query policy, persistence and online state arrive in CS-014. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 5 * 60_000,
      retry: (failures, error) => error instanceof NetworkError && failures < MAX_READ_RETRIES,
    },
    // Offline they fail at once. The default mode would pause them and send them later,
    // when the user no longer expects it (CS-003 plan section 6.4: no offline queue).
    mutations: { networkMode: 'always', retry: false },
  },
});
