import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';

import { getListMyRidesQueryKey } from '@/api/generated/endpoints';
import { usePastRides, useRideSummaries } from '@/features/events';
import { useBlockedNow, withoutBlocked } from '@/lib/query/blocked';
import type { CachedRides } from '@/lib/query/persistence';

import { allRides, countToAnswer, endedOf } from './my-rides';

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
  // Kept until the past has them: a way back must not be gone in between, nor its contact.
  // Outside the queries, so a block has to take the person off here too.
  const blocks = useBlockedNow();
  const [last, setLast] = useState({ page: coming.data, blocks, ended: [] as CachedRides[] });
  if (last.page !== coming.data || last.blocks !== blocks) {
    const listed = last.page?.items ?? [];
    const isListed = new Set(listed.map(({ event }) => event.id));
    // Each event once: it can be kept already while the list still has it.
    const before = [...listed, ...last.ended.filter(({ event }) => !isListed.has(event.id))];
    const ended = withoutBlocked(blocks, endedOf(before, new Date()));
    setLast({ page: coming.data, blocks, ended });
  }
  const rides = useMemo(() => {
    if (!coming.data) return undefined;
    const { items } = coming.data;
    const ended = past.data?.items ?? [];
    const known = new Set([...items, ...ended].map(({ event }) => event.id));
    const left = last.ended.filter(({ event }) => !known.has(event.id));
    return allRides([...items, ...left], ended, now);
  }, [coming.data, last.ended, past.data, now]);
  return { rides, coming, past };
}

/** How many people wait for my answer. */
export const useToAnswer = (now: Date): number =>
  countToAnswer(useRideSummaries().data?.items ?? [], now);
