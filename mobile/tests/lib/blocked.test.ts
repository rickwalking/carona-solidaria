import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react-native';
import { createElement, type ReactNode } from 'react';

import {
  getFindNearbyOffersQueryKey,
  getListMyRidesQueryKey,
  getRevealBookingQueryKey,
} from '@/api/generated/endpoints';
import type { BookingRead, EventRides, NearbyOffers } from '@/api/generated/model';
import { useKeepBooking, useKeepOffer } from '@/features/rides/queries';
import {
  forgetBlocked,
  hideBlocked,
  nearbyWithoutBlocked,
  offerWithoutBlocked,
  ridesWithoutBlocked,
} from '@/lib/query/blocked';

import { booking, event, id, offer, ridesFor } from '../support/rides';

const MARCOS = booking({ id: id(80), role: 'driver', seats: 2 });
const AGAIN = booking({ id: id(81), direction: 'from_event' });
const OTHER = booking({ id: id(82), counterpart: { first_name: 'Marcos', tile: 67 } });
const NAMELESS = { first_name: null, tile: 66 };
const RIDES = getListMyRidesQueryKey();
const PAST = getListMyRidesQueryKey({ past: true });
const NEARBY = getFindNearbyOffersQueryKey(id(1), { lat: 1, lng: 2 });

const rides = (...bookings: BookingRead[]) => [ridesFor(event(1, '2027-01-10'), { bookings })];
const ids = (list: EventRides[]) => list.flatMap(({ bookings }) => bookings.map((one) => one.id));

let client: QueryClient;
beforeEach(() => {
  jest.useFakeTimers();
  client = new QueryClient();
});
afterEach(() => {
  client.clear();
  jest.useRealTimers();
});

it('takes the booking out for good, and others of the same person for a short time', () => {
  hideBlocked(client, MARCOS);
  expect(ids(ridesWithoutBlocked(client, rides(MARCOS, AGAIN, OTHER)))).toEqual([OTHER.id]);
  jest.setSystemTime(Date.now() + 3 * 60_000);
  // Somebody else can have the same first name and tile.
  expect(ids(ridesWithoutBlocked(client, rides(MARCOS, AGAIN, OTHER)))).toEqual([
    AGAIN.id,
    OTHER.id,
  ]);
});

it('leaves what has ended where it is', () => {
  hideBlocked(client, MARCOS);
  const ended = { ...MARCOS, status: 'cancelled_by_driver' as const };
  expect(ids(ridesWithoutBlocked(client, rides(ended)))).toEqual([ended.id]);
});

it('never takes one deleted account for another', () => {
  hideBlocked(client, { ...MARCOS, counterpart: NAMELESS });
  const other = { ...AGAIN, counterpart: NAMELESS };
  expect(ids(ridesWithoutBlocked(client, rides(other)))).toEqual([other.id]);
});

it('changes every list that is loaded: rides to come, past rides and nearby', () => {
  const mine = offer({ seats_total: 4, seats_taken: 3, bookings: [MARCOS, OTHER] });
  const list = [ridesFor(event(1, '2027-01-10'), { offers: [mine], bookings: [AGAIN] })];
  client.setQueryData(RIDES, { items: list, next_cursor: null });
  client.setQueryData(PAST, { items: list, next_cursor: null });
  client.setQueryData<NearbyOffers>(NEARBY, {
    items: [
      { driver: MARCOS.counterpart } as NearbyOffers['items'][number],
      { driver: OTHER.counterpart } as NearbyOffers['items'][number],
    ],
  });
  for (const one of [MARCOS, AGAIN, OTHER]) {
    client.setQueryData<unknown>(getRevealBookingQueryKey(one.id), { phone: '1' });
  }
  hideBlocked(client, MARCOS);
  for (const key of [RIDES, PAST]) {
    expect(client.getQueryData<{ items: EventRides[] }>(key)?.items[0]).toMatchObject({
      bookings: [],
      offers: [{ seats_taken: 1, bookings: [OTHER] }],
    });
  }
  expect(client.getQueryData<NearbyOffers>(NEARBY)?.items).toEqual([{ driver: OTHER.counterpart }]);
  const known = [MARCOS, AGAIN, OTHER].map((one) =>
    client.getQueryData(getRevealBookingQueryKey(one.id)),
  );
  expect(known).toEqual([undefined, undefined, { phone: '1' }]);
});

it('remembers nobody after an unblock or a sign-out', () => {
  const nearby = { items: [{ driver: MARCOS.counterpart }] } as NearbyOffers;
  for (const forget of [() => forgetBlocked(client, 'Marcos'), () => client.clear()]) {
    hideBlocked(client, MARCOS);
    expect(nearbyWithoutBlocked(client, nearby).items).toEqual([]);
    forget();
    expect(nearbyWithoutBlocked(client, nearby).items).toHaveLength(1);
    expect(ids(ridesWithoutBlocked(client, rides(MARCOS)))).toEqual([MARCOS.id]);
  }
});

it('still hides the others after one unblock', () => {
  const lucia = { ...AGAIN, counterpart: { first_name: 'Lúcia', tile: 9 } };
  hideBlocked(client, MARCOS);
  hideBlocked(client, lucia);
  forgetBlocked(client, 'Marcos');
  expect(ids(ridesWithoutBlocked(client, rides(MARCOS, lucia)))).toEqual([MARCOS.id]);
});

it('is not undone by the late answer to another change', async () => {
  const mine = offer({ seats_total: 4, bookings: [] });
  client.setQueryData(RIDES, {
    items: [ridesFor(event(1, '2027-01-10'), { offers: [mine] })],
    next_cursor: null,
  });
  hideBlocked(client, MARCOS);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const { result } = await renderHook(
    () => ({ booking: useKeepBooking(), offer: useKeepOffer() }),
    { wrapper },
  );
  const shown = () => client.getQueryData<{ items: EventRides[] }>(RIDES)?.items[0]?.offers[0];
  result.current.booking(MARCOS);
  expect(shown()).toMatchObject({ bookings: [], seats_taken: 0 });
  const answer = { ...mine, notes: 'x', seats_taken: 2, bookings: [MARCOS] };
  result.current.offer(answer, ridesFor(event(1, '2027-01-10'), {}).event);
  expect(shown()).toMatchObject({ notes: 'x', bookings: [], seats_taken: 0 });
});

it('takes nothing from the history that the API keeps', () => {
  jest.setSystemTime(new Date('2027-01-10T12:00:00-03:00'));
  const there = MARCOS;
  const both = { ...AGAIN, direction: 'round_trip' as const };
  const done = { ...AGAIN, id: id(84), status: 'completed' as const };
  hideBlocked(client, MARCOS);
  const after = () => ids(ridesWithoutBlocked(client, rides(there, both, done)));
  // The way there has happened. People may still be on the way back.
  expect(after()).toEqual([there.id, done.id]);
  jest.setSystemTime(new Date('2027-01-11T11:31:00-03:00'));
  hideBlocked(client, MARCOS);
  expect(after()).toEqual([there.id, both.id, done.id]);
  // The page of my offer loses the person in any case.
  const blocks = [{ ...MARCOS.counterpart, booking: MARCOS.id, at: Date.now() }];
  const mine = offer({ seats_taken: 2, bookings: [there, done] });
  expect(offerWithoutBlocked(blocks, mine)).toMatchObject({ seats_taken: 0, bookings: [done] });
});

it('does not bring my own booking back with a late answer', async () => {
  const mine = { ...MARCOS, role: 'passenger' as const };
  hideBlocked(client, mine);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const { result } = await renderHook(() => useKeepBooking(), { wrapper });
  const shown = () => ids(client.getQueryData<{ items: EventRides[] }>(RIDES)?.items ?? []);
  for (const listed of [[OTHER], [{ ...mine, status: 'pending' as const }, OTHER]]) {
    client.setQueryData(RIDES, { items: rides(...listed), next_cursor: null });
    result.current(mine);
    expect(shown()).toEqual([OTHER.id]);
  }
});

it('takes a driver off what was restored from the device, which stays as old as it was', () => {
  const kept = {
    summary: true,
    next_cursor: null,
    items: [
      {
        event: event(1, '2027-01-10'),
        requests: [],
        bookings: [MARCOS, OTHER],
        // Nothing says who the passengers are.
        offers: [
          {
            ...offer({ seats_taken: 1 }),
            bookings: [{ direction: 'to_event', initiated_by: 'driver', status: 'accepted' }],
          },
        ],
      },
    ],
  };
  const updatedAt = Date.now() - 60 * 60_000;
  client.setQueryData<unknown>(RIDES, kept, { updatedAt });
  hideBlocked(client, MARCOS);
  expect(client.getQueryData<unknown>(RIDES)).toEqual({
    ...kept,
    items: [{ ...kept.items[0], bookings: [OTHER] }],
  });
  expect(client.getQueryState(RIDES)?.dataUpdatedAt).toBe(updatedAt);
});
