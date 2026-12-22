import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';

import type { ErrorType } from '@/api/client';
import {
  findNearbyOffers,
  findNearbyRequests,
  getBooking,
  getFindNearbyOffersQueryKey,
  getFindNearbyRequestsQueryKey,
  getGetBookingQueryKey,
  getGetMyLocationQueryKey,
  getListMyRidesQueryKey,
  getRevealBookingQueryKey,
  revealBooking,
} from '@/api/generated/endpoints';
import type {
  AreaPoint,
  BookingRead,
  EventRides,
  EventRidesPage,
  NearbyOffers,
  NearbyRequests,
  OfferRead,
  Problem,
  RevealRead,
} from '@/api/generated/model';
import { ApiProblem, NetworkError } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { useJustEnded, useMyRides, usePastRides } from '@/features/events';
import { useMyLocation } from '@/features/home-area';
import { track } from '@/lib/analytics';
import {
  nearbyWithoutBlocked,
  offerWithoutBlocked,
  ridesWithoutBlocked,
  useBlockedNow,
} from '@/lib/query/blocked';
import { BOOKING_POLICY, NEARBY_POLICY, REVEAL_POLICY } from '@/lib/query/client';
import { useAppInUse, useOnline } from '@/lib/query/online';
import { isWhole, type CachedRidesPage } from '@/lib/query/persistence';
import { forgetReveals, refreshRides } from '@/lib/query/rides';

type LoadError = ErrorType<Problem>;

const uuid = z.uuid();
/** An id of a route can come from a link, so it may be anything. */
export const isId = (id: string | undefined): id is string => uuid.safeParse(id).success;

/** Only a placeholder: the query is off until the region is known. */
const NOWHERE: AreaPoint = { lat: 0, lng: 0 };

/**
 * Offers around my region. The centre is the area that the API gave, never where the phone is.
 * Kept in memory only.
 */
export function useNearbyOffers(eventId: string) {
  const area = useMyLocation().data?.area_point ?? null;
  const centre = area ?? NOWHERE;
  return useQuery<NearbyOffers, LoadError>({
    queryKey: getFindNearbyOffersQueryKey(eventId, centre),
    queryFn: async ({ client, signal }) =>
      nearbyWithoutBlocked(client, await findNearbyOffers(eventId, centre, { signal })),
    enabled: area !== null && isId(eventId),
    ...NEARBY_POLICY,
  });
}

/** Who asks for a ride around my region. The API tells it only to members with an open offer. */
export function useNearbyRequests(eventId: string) {
  const area = useMyLocation().data?.area_point ?? null;
  const centre = area ?? NOWHERE;
  return useQuery<NearbyRequests, LoadError>({
    queryKey: getFindNearbyRequestsQueryKey(eventId, centre),
    queryFn: async ({ client, signal }) =>
      nearbyWithoutBlocked(client, await findNearbyRequests(eventId, centre, { signal })),
    enabled: area !== null && isId(eventId),
    ...NEARBY_POLICY,
  });
}

/** What I have for one event. Undefined while it is not known, or when there is nothing. */
export const useRidesOf = (eventId: string | undefined): EventRides | undefined =>
  useMyRides().data?.items.find(({ event }) => event.id === eventId);

const withOffer = (items: readonly EventRides[] | undefined, id: string) =>
  items?.find(({ offers }) => offers.some((offer) => offer.id === id));

/**
 * My own offer with everything of its event. After the event the list of rides to come does not
 * have it any more, while people may still be on the way back or somebody did not come.
 */
export function useMyOffer(id: string) {
  const rides = useMyRides();
  const coming = withOffer(rides.data?.items, id);
  const ended = useJustEnded(isId(id) && rides.data !== undefined && coming === undefined);
  const mine = coming ?? withOffer(ended.data, id);
  const found = mine?.offers.find((offer) => offer.id === id);
  const blocks = useBlockedNow();
  const offer = useMemo(() => found && offerWithoutBlocked(blocks, found), [blocks, found]);
  // The list of rides to come may be too old to have it, so a failure there counts too.
  const query = rides.data === undefined || rides.error ? rides : ended;
  const isLoading = rides.isFetching || ended.isFetching;
  return {
    mine,
    offer,
    /** Of what is on screen. */
    shown: coming ? rides : ended,
    /** Set while the offer may still come: the list can be older than the offer. */
    waitsFor:
      isId(id) && !mine && (query.data === undefined || query.error !== null || isLoading)
        ? { ...query, data: undefined }
        : undefined,
  };
}

/** What a repeat needs of my offer. The page keeps it, so it must not have the passengers. */
export type OfferToRepeat = Omit<OfferRead, 'bookings'>;

/** Any offer of mine that the lists still have: to come, or of the last 90 days. */
export function useOfferToRepeat(id: string) {
  const rides = useMyRides();
  const past = usePastRides();
  const mine = withOffer(rides.data?.items, id) ?? withOffer(past.data?.items, id);
  const old = useMemo(() => {
    const found = mine?.offers.find((offer) => offer.id === id);
    if (!mine || !found) return undefined;
    const { bookings: _passengers, ...offer } = found;
    return { event: mine.event, offer: offer satisfies OfferToRepeat };
  }, [mine, id]);
  const missing = [rides, past].find((query) => query.data === undefined || query.error !== null);
  const loading = rides.isFetching ? rides : past.isFetching ? past : undefined;
  const query = missing ?? loading;
  return { old, waitsFor: isId(id) && !old && query ? { ...query, data: undefined } : undefined };
}

export const useBooking = (id: string) =>
  useQuery<BookingRead, LoadError>({
    queryKey: getGetBookingQueryKey(id),
    queryFn: ({ signal }) => getBooking(id, { signal }),
    enabled: isId(id),
    ...BOOKING_POLICY,
  });

/**
 * The contact of the other person. `open`: the ride is confirmed and its time has not passed.
 * As soon as that ends, by a cancellation or by the clock, the contact is forgotten.
 */
export function useReveal(bookingId: string, open: boolean) {
  const queryClient = useQueryClient();
  const online = useOnline();
  const inUse = useAppInUse();
  useEffect(() => {
    if (!open) forgetReveals(queryClient, bookingId);
  }, [open, bookingId, queryClient]);
  const { data, error, refetch } = useQuery<RevealRead, LoadError>({
    queryKey: getRevealBookingQueryKey(bookingId),
    queryFn: ({ signal }) => revealBooking(bookingId, { signal }),
    // In the background it would come back right after it was forgotten.
    enabled: open && online && inUse,
    ...REVEAL_POLICY,
  });
  // Hidden again by the API: what was loaded before must not stay on screen.
  const isHidden = error instanceof ApiProblem && error.status === 404;
  return { data: open && online && !isHidden ? data : undefined, isHidden, error, refetch };
}

const problemType = (error: unknown) =>
  error instanceof ApiProblem ? error.type : error instanceof NetworkError ? 'network' : 'unknown';

/**
 * A change of a ride. A second tap does nothing while the first one is on its way, and a try
 * after a lost answer repeats the same request. Afterwards everything about rides is read again,
 * also after a refusal: then the screen was out of date.
 */
export function useRideAction<TData, TVariables = void>(
  send: (variables: TVariables, request: RequestInit) => Promise<TData>,
  onDone: (data: TData, variables: TVariables) => void,
) {
  const queryClient = useQueryClient();
  // The body can hold an exact point, so it is not kept after the answer.
  const { submit, isPending, error, reset } = useIdempotentMutation(send, { gcTime: 0 });
  const running = useRef(false);
  /** Resolves to what went wrong, for a screen where the thing itself may be gone by then. */
  const run = async (variables: TVariables): Promise<unknown> => {
    if (running.current) return null;
    running.current = true;
    try {
      const data = await submit(variables);
      onDone(data, variables);
      void refreshRides(queryClient);
      return null;
    } catch (failure) {
      track('error_shown', { problem_type: problemType(failure) });
      if (problemType(failure) === 'location-required') {
        void queryClient.invalidateQueries({ queryKey: getGetMyLocationQueryKey() });
      }
      // Also after a lost answer: the change may have been made.
      void refreshRides(queryClient);
      return failure;
    } finally {
      running.current = false;
    }
  };
  return { run, busy: isPending, error, reset };
}

const seatsOf = (bookings: readonly BookingRead[]) =>
  bookings.filter(({ status }) => status === 'accepted').reduce((sum, { seats }) => sum + seats, 0);

function withBooking(offer: OfferRead, booking: BookingRead): OfferRead {
  if (offer.id !== booking.offer_id) return offer;
  const bookings = [...offer.bookings.filter(({ id }) => id !== booking.id), booking];
  return { ...offer, bookings, seats_taken: seatsOf(bookings) };
}

/** Changes my rides on every screen, to come and past, until the lists are read again. */
const changeRides = (client: QueryClient, change: (rides: EventRides) => EventRides): void => {
  client.setQueriesData<CachedRidesPage>({ queryKey: getListMyRidesQueryKey() }, (old) =>
    // A summary from the device has no ids of passengers to go by. It is loaded again anyway.
    // The answer to a change can still have the booking of somebody I blocked.
    old && isWhole(old)
      ? { ...old, items: ridesWithoutBlocked(client, old.items.map(change)) }
      : old,
  );
};

const changeOffers = (client: QueryClient, change: (offer: OfferRead) => OfferRead): void =>
  changeRides(client, (rides) => ({ ...rides, offers: rides.offers.map(change) }));

const changeMyBooking = (client: QueryClient, booking: BookingRead): void =>
  changeRides(client, (rides) => ({
    ...rides,
    bookings: rides.bookings.map((one) => (one.id === booking.id ? booking : one)),
  }));

type EventOfRides = EventRides['event'];

/** My offer as the API answered, new or changed, until the list is read again. */
export function useKeepOffer() {
  const queryClient = useQueryClient();
  return useCallback(
    (offer: OfferRead, event: EventOfRides) => {
      changeOffers(queryClient, (old) => (old.id === offer.id ? offer : old));
      queryClient.setQueryData<EventRidesPage>(getListMyRidesQueryKey(), (old) => {
        if (!old || withOffer(old.items, offer.id)) return old;
        const mine = old.items.find((rides) => rides.event.id === event.id);
        const others = old.items.filter((rides) => rides !== mine);
        const rides = mine ?? { event, offers: [], requests: [], bookings: [] };
        const changed = { ...rides, offers: [...rides.offers, offer] };
        return { ...old, items: ridesWithoutBlocked(queryClient, [...others, changed]) };
      });
    },
    [queryClient],
  );
}

/** After the API cancelled my offer, with the bookings that `ends` names. */
export function useKeepCancelledOffer() {
  const queryClient = useQueryClient();
  return useCallback(
    ({ id }: OfferRead, ends: (booking: BookingRead) => boolean) => {
      changeOffers(queryClient, (offer) => {
        if (offer.id !== id) return offer;
        const bookings = offer.bookings.map((booking) => {
          if (!ends(booking)) return booking;
          forgetReveals(queryClient, booking.id);
          return { ...booking, status: 'cancelled_by_driver' as const };
        });
        return { ...offer, status: 'cancelled', bookings };
      });
    },
    [queryClient],
  );
}

/**
 * Forgets each contact as soon as its ride is not in `open` any more: cancelled by either side,
 * over, or gone from my rides with its event. Whatever showed it may be gone as well by then.
 * `settled` is false while a ride may only be missing because its list is on the way.
 */
export function useForgetClosed(open: readonly string[], settled = true): void {
  const queryClient = useQueryClient();
  const before = useRef<readonly string[]>([]);
  const ids = open.join();
  useEffect(() => {
    if (!settled) return;
    const now = ids === '' ? [] : ids.split(',');
    for (const id of before.current) if (!now.includes(id)) forgetReveals(queryClient, id);
    before.current = now;
  }, [ids, settled, queryClient]);
}

/** Puts the new state of a booking on every screen at once. */
export function useKeepBooking() {
  const queryClient = useQueryClient();
  return useCallback(
    (booking: BookingRead) => {
      queryClient.setQueryData(getGetBookingQueryKey(booking.id), booking);
      if (booking.role === 'driver') changeOffers(queryClient, (o) => withBooking(o, booking));
      else changeMyBooking(queryClient, booking);
      if (booking.status !== 'accepted') forgetReveals(queryClient, booking.id);
    },
    [queryClient],
  );
}

/**
 * The last value there was. A form keeps its offer when the offer leaves the list, unless
 * `isGone` says that it must go from the screen too.
 */
export function useLast<T>(
  value: T | undefined,
  isGone: (last: T) => boolean = () => false,
): T | undefined {
  const [last, setLast] = useState(value);
  if (value === undefined && last !== undefined && isGone(last)) {
    setLast(undefined);
    return undefined;
  }
  if (value !== undefined && value !== last) setLast(value);
  return value ?? last;
}
