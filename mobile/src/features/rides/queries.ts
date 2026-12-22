import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';

import type { ErrorType } from '@/api/client';
import {
  findNearbyOffers,
  getBooking,
  getFindNearbyOffersQueryKey,
  getGetBookingQueryKey,
  getGetMyLocationQueryKey,
  getRevealBookingQueryKey,
  revealBooking,
} from '@/api/generated/endpoints';
import type {
  AreaPoint,
  BookingRead,
  EventRides,
  NearbyOffers,
  Problem,
  RevealRead,
} from '@/api/generated/model';
import { ApiProblem, NetworkError } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { useMyRides } from '@/features/events';
import { useMyLocation } from '@/features/home-area';
import { track } from '@/lib/analytics';
import { BOOKING_POLICY, NEARBY_POLICY, REVEAL_POLICY } from '@/lib/query/client';
import { useAppInUse, useOnline } from '@/lib/query/online';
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
    queryFn: ({ signal }) => findNearbyOffers(eventId, centre, { signal }),
    enabled: area !== null && isId(eventId),
    ...NEARBY_POLICY,
  });
}

/** What I have for one event. Undefined while it is not known, or when there is nothing. */
export const useRidesOf = (eventId: string | undefined): EventRides | undefined =>
  useMyRides().data?.items.find(({ event }) => event.id === eventId);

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
  const run = async (variables: TVariables): Promise<void> => {
    if (running.current) return;
    running.current = true;
    try {
      const data = await submit(variables);
      onDone(data, variables);
      void refreshRides(queryClient);
    } catch (failure) {
      track('error_shown', { problem_type: problemType(failure) });
      if (problemType(failure) === 'location-required') {
        void queryClient.invalidateQueries({ queryKey: getGetMyLocationQueryKey() });
      }
      // Also after a lost answer: the change may have been made.
      void refreshRides(queryClient);
    } finally {
      running.current = false;
    }
  };
  return { run, busy: isPending, error, reset };
}

/** Puts the new state of a booking on every screen at once. */
export function useKeepBooking() {
  const queryClient = useQueryClient();
  return useCallback(
    (booking: BookingRead) => {
      queryClient.setQueryData(getGetBookingQueryKey(booking.id), booking);
      if (booking.status !== 'accepted') forgetReveals(queryClient, booking.id);
    },
    [queryClient],
  );
}

/** The last value there was. A form keeps its offer when the offer leaves the list. */
export function useLast<T>(value: T | undefined): T | undefined {
  const [last, setLast] = useState(value);
  if (value !== undefined && value !== last) setLast(value);
  return value ?? last;
}
