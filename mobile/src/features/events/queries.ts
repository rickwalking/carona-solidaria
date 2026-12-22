import { useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { allPages } from '@/api/all-pages';
import type { ErrorType } from '@/api/client';
import {
  getEvent,
  getGetEventQueryKey,
  getListEventsQueryKey,
  getListMyRidesQueryKey,
  listEvents,
  listMyRides,
} from '@/api/generated/endpoints';
import type { EventRidesPage, Problem } from '@/api/generated/model';
import { EVENTS_POLICY, RIDES_POLICY } from '@/lib/query/client';
import type { CachedEvent } from '@/lib/query/persistence';

const LIST = getListEventsQueryKey();

type LoadError = ErrorType<Problem>;

export interface CachedEvents {
  items: CachedEvent[];
  next_cursor: string | null;
}

export const useEvents = () =>
  useQuery<CachedEvents, LoadError>({
    queryKey: LIST,
    queryFn: async ({ client, signal }) => {
      const events = await allPages((page) => listEvents(page, { signal }));
      // Both are kept on the device: without this an event could be older than its row.
      for (const event of events.items) {
        client.setQueryData<CachedEvent>(getGetEventQueryKey(event.id), (old) => old && event);
      }
      return events;
    },
    ...EVENTS_POLICY,
  });

/** My offers, requests and bookings of the events to come, by event. */
export const useMyRides = () =>
  useQuery<EventRidesPage, LoadError>({
    queryKey: getListMyRidesQueryKey(),
    queryFn: ({ signal }) => allPages((page) => listMyRides(page, { signal })),
    ...RIDES_POLICY,
  });

const eventId = z.uuid();
/** The id can come from a link, so it may be anything. */
export const isEventId = (id: string): boolean => eventId.safeParse(id).success;

/** Cancelled events are not in the list. */
const withEvent = (items: CachedEvent[], event: CachedEvent): CachedEvent[] =>
  items.flatMap((item) => (item.id !== event.id ? [item] : event.is_active ? [event] : []));

/** Starts from the event of the list, so it opens at once, and also without a connection. */
export function useEvent(id: string) {
  const queryClient = useQueryClient();
  return useQuery<CachedEvent, LoadError>({
    queryKey: getGetEventQueryKey(id),
    queryFn: async ({ client, signal }) => {
      const event = await getEvent(id, { signal });
      // The row follows. The age of the list stays: the other events were not loaded.
      client.setQueryData<CachedEvents>(
        LIST,
        (old) => old && { ...old, items: withEvent(old.items, event) },
        { updatedAt: client.getQueryState(LIST)?.dataUpdatedAt },
      );
      return event;
    },
    enabled: isEventId(id),
    ...EVENTS_POLICY,
    // An event restored from the device is recent but has no position: it is loaded again.
    staleTime: ({ state }) => (state.data?.venue_point ? EVENTS_POLICY.staleTime : 0),
    initialData: () =>
      queryClient.getQueryData<CachedEvents>(LIST)?.items.find((event) => event.id === id),
    initialDataUpdatedAt: () => queryClient.getQueryState(LIST)?.dataUpdatedAt,
  });
}
