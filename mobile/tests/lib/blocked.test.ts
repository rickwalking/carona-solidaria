import { QueryClient } from '@tanstack/react-query';

import {
  getFindNearbyOffersQueryKey,
  getListMyRidesQueryKey,
  getRevealBookingQueryKey,
} from '@/api/generated/endpoints';
import type { BookingRead, EventRides, NearbyOffers } from '@/api/generated/model';
import {
  forgetBlocked,
  hideBlocked,
  nearbyWithoutBlocked,
  ridesWithoutBlocked,
} from '@/lib/query/blocked';

import { booking, event, id, offer, ridesFor } from '../support/rides';

const MARCOS = booking({ id: id(80), role: 'driver', seats: 2 });
const AGAIN = booking({ id: id(81), direction: 'from_event' });
const OTHER = booking({ id: id(82), counterpart: { first_name: 'Marcos', tile: 67 } });
const NAMELESS = { first_name: null, tile: 66 };
const RIDES = getListMyRidesQueryKey();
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

it('changes every list that is loaded: rides, those that just ended, and nearby', () => {
  const mine = offer({ seats_total: 4, seats_taken: 3, bookings: [MARCOS, OTHER] });
  const list = [ridesFor(event(1, '2027-01-10'), { offers: [mine], bookings: [AGAIN] })];
  client.setQueryData(RIDES, { items: list, next_cursor: null });
  client.setQueryData(['/api/v1/me/rides', { past: true }, 'just-ended'], list);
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
  for (const [, data] of client.getQueriesData<EventRides[] | { items: EventRides[] }>({
    queryKey: RIDES,
  })) {
    const [first] = Array.isArray(data) ? data : (data?.items ?? []);
    expect(first).toMatchObject({ bookings: [], offers: [{ seats_taken: 1, bookings: [OTHER] }] });
  }
  expect(client.getQueryData<NearbyOffers>(NEARBY)?.items).toEqual([{ driver: OTHER.counterpart }]);
  const known = [MARCOS, AGAIN, OTHER].map((one) =>
    client.getQueryData(getRevealBookingQueryKey(one.id)),
  );
  expect(known).toEqual([undefined, undefined, { phone: '1' }]);
});

it('remembers nobody after an unblock or a sign-out', () => {
  const nearby = { items: [{ driver: MARCOS.counterpart }] } as NearbyOffers;
  for (const forget of [() => forgetBlocked(client), () => client.clear()]) {
    hideBlocked(client, MARCOS);
    expect(nearbyWithoutBlocked(client, nearby).items).toEqual([]);
    forget();
    expect(nearbyWithoutBlocked(client, nearby).items).toHaveLength(1);
    expect(ids(ridesWithoutBlocked(client, rides(MARCOS)))).toEqual([MARCOS.id]);
  }
});
