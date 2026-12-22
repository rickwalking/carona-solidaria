import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo } from 'react';

import { getListMyRidesQueryKey } from '@/api/generated/endpoints';
import { usePastRides, useRideSummaries } from '@/features/events';

import { allRides, countToAnswer } from './my-rides';

/**
 * Everything I offer, asked for or have, also of events that ended: a way back outlives its
 * event. For the root screens, which stay open behind the others.
 */
export function useAllRides(now: Date) {
  const client = useQueryClient();
  const coming = useRideSummaries();
  const past = usePastRides();
  // A root screen is not opened again, so coming back to it would load nothing by itself.
  useFocusEffect(
    useCallback(() => {
      const queryKey = getListMyRidesQueryKey();
      void client.refetchQueries({ queryKey, type: 'active', stale: true });
    }, [client]),
  );
  const rides = useMemo(
    () => coming.data && allRides(coming.data.items, past.data?.items ?? [], now),
    [coming.data, past.data, now],
  );
  return { rides, coming, past };
}

/** How many people wait for my answer. */
export const useToAnswer = (now: Date): number =>
  countToAnswer(useRideSummaries().data?.items ?? [], now);
