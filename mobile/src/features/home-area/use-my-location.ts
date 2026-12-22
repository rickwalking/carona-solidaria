import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { ErrorType } from '@/api/client';
import { getGetMyLocationQueryKey, getMyLocation, saveMyLocation } from '@/api/generated/endpoints';
import type { LocationRead, Problem } from '@/api/generated/model';
import { ApiProblem } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import type { Point } from '@/lib/location';
import { LOCATION_POLICY } from '@/lib/query/client';
import { refreshNearby } from '@/lib/query/rides';

const LOCATION = getGetMyLocationQueryKey();

/** My region, never the exact point: the API does not give that back. Memory only. */
export const useMyLocation = () =>
  useQuery<LocationRead, ErrorType<Problem>>({
    queryKey: LOCATION,
    queryFn: ({ signal }) => getMyLocation({ signal }),
    ...LOCATION_POLICY,
  });

/** The exact point leaves the phone here, once, and is not kept after the answer. */
export function useSaveLocation() {
  const queryClient = useQueryClient();
  return useIdempotentMutation(
    async (point: Point, request) => {
      const location = await saveMyLocation({ point }, request).catch((error: unknown) => {
        if (error instanceof ApiProblem && error.type === 'location-change-limit') {
          // Used up on another phone. The region stays the one it was.
          queryClient.setQueryData<LocationRead>(
            LOCATION,
            (old) => old && { ...old, changes_left_today: 0 },
          );
        }
        throw error;
      });
      queryClient.setQueryData<LocationRead>(LOCATION, location);
      await refreshNearby(queryClient);
      return location;
    },
    { gcTime: 0 },
  );
}
