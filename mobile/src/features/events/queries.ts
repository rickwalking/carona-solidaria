import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { ridesWithoutBlocked } from '@/lib/query/blocked';
import { isWhole, type CachedEvent, type CachedRidesPage } from '@/lib/query/persistence';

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

const COMING_RIDES = queryOptions<CachedRidesPage, LoadError>({
  queryKey: getListMyRidesQueryKey(),
  queryFn: async ({ client, signal }) => {
    const rides = await allPages((page) => listMyRides(page, { signal }));
    return { ...rides, items: ridesWithoutBlocked(client, rides.items) };
  },
  ...RIDES_POLICY,
  // What the device kept is recent but has no details: it is loaded again.
  staleTime: ({ state }) => (state.data && isWhole(state.data) ? RIDES_POLICY.staleTime : 0),
});

const wholeOnly = (page: CachedRidesPage): EventRidesPage | undefined =>
  isWhole(page) ? page : undefined;

/**
 * My offers, requests and bookings of the events to come, by event. For screens that need the
 * details of a ride: what was restored from the device does not count as data here.
 */
export const useMyRides = () => useQuery({ ...COMING_RIDES, select: wholeOnly });

/** The same rides, for a list: also what the device kept, without the details. */
export const useRideSummaries = () => useQuery(COMING_RIDES);

const PAST_RIDES = queryOptions<EventRidesPage, LoadError>({
  queryKey: getListMyRidesQueryKey({ past: true }),
  queryFn: async ({ client, signal }) => {
    const rides = await allPages((page) => listMyRides({ ...page, past: true }, { signal }));
    return { ...rides, items: ridesWithoutBlocked(client, rides.items) };
  },
  ...RIDES_POLICY,
});

/** Of events that ended or were cancelled in the last 90 days, the latest first. Not stored. */
export const usePastRides = () => useQuery(PAST_RIDES);

/** People may still be on the way back this long after the event has ended. */
const WAY_BACK_MS = 24 * 60 * 60_000;

const justEndedOf = ({ items }: EventRidesPage) => {
  const since = Date.now() - WAY_BACK_MS;
  return items.filter(
    ({ event }) => event.is_active && new Date(event.ends_at).getTime() > since,
  );
};

const waysBackOf = (page: EventRidesPage) =>
  justEndedOf(page).map((rides) => ({
    ...rides,
    offers: rides.offers.filter(({ direction }) => direction !== 'to_event'),
    bookings: rides.bookings.filter(({ direction }) => direction !== 'to_event'),
    requests: rides.requests.filter(({ direction }) => direction !== 'to_event'),
  }));

/** Of events that ended in the last 24 h, which `useMyRides` no longer has: the ways back. */
export const useWaysBack = (enabled = true) =>
  useQuery({ ...PAST_RIDES, enabled, select: waysBackOf });

/** The same with the ways there. They are over, but a no-show can still be marked. */
export const useJustEnded = (enabled = true) =>
  useQuery({ ...PAST_RIDES, enabled, select: justEndedOf });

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
