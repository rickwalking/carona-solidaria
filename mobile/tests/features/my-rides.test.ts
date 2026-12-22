import type { EventRead, EventRides } from '@/api/generated/model';
import {
  allRides,
  comingRides,
  countToAnswer,
  nextRide,
  openContacts,
  pastRides,
  type RidesOfEvent,
} from '@/features/rides/my-rides';

import { booking, event, id, NOW, offer, request, ridesFor } from '../support/rides';

const WORSHIP = event(1, '2027-01-10');
const LATER = event(2, '2027-01-17');
const mine = (things: Partial<EventRides>, of: EventRead = WORSHIP) => ridesFor(of, things);
const at = (time: string) => new Date(`2027-01-10T${time}:00-03:00`);

const LAST = '2027-01-10T11:30:00-03:00';
const asks = booking({ id: id(60), role: 'driver', status: 'pending' });
const invited = booking({
  id: id(61),
  status: 'pending',
  initiated_by: 'driver',
  direction: 'from_event',
  departure_at: LAST,
});
const back = booking({ id: id(62), direction: 'from_event', departure_at: LAST });
const there = booking({ id: id(63) });

const ids = (groups: RidesOfEvent[]) => groups.map(({ rides }) => rides.map(({ ride }) => ride.id));

describe('rides to come', () => {
  it('are by event, the next one first, and in it what I have to answer', () => {
    const groups = comingRides(
      [mine({ requests: [request({ id: id(64) })] }, LATER), mine({ bookings: [there, invited] })],
      NOW,
    );
    expect(ids(groups)).toEqual([[id(61), id(63)], [id(64)]]);
    expect(groups[0]?.rides.map(({ toAnswer }) => toAnswer)).toEqual([1, 0]);
  });

  it('are not the ones that ended before the event', () => {
    const over = mine({
      offers: [offer({ status: 'cancelled' })],
      bookings: [
        booking({ status: 'declined' }),
        booking({ status: 'expired' }),
        booking({ status: 'cancelled_by_driver' }),
      ],
      requests: [request({ status: 'cancelled' })],
    });
    expect(comingRides([over], NOW)).toEqual([]);
    expect(ids(pastRides([over], NOW))[0]).toHaveLength(5);
  });

  it('do not repeat a request that a booking answered', () => {
    const answered = mine({ bookings: [there], requests: [request({ status: 'matched' })] });
    expect(ids(comingRides([answered], NOW))).toEqual([[there.id]]);
    expect(pastRides([answered], NOW)).toEqual([]);
  });

  it.each([
    ['11:29', [id(63), id(62)]],
    ['11:30', [id(62)]],
    ['13:29', [id(62)]],
    ['13:30', []],
  ])('keep a confirmed way back for as long as its contact: %s', (time, left) => {
    const rides = [mine({ bookings: [back, there] })];
    expect(ids(comingRides(rides, at(time))).flat()).toEqual(left);
    expect(ids(pastRides(rides, at(time))).flat()).toHaveLength(2 - left.length);
  });

  it('keep my offer after the event only while a passenger can be reached', () => {
    const passenger = { ...back, role: 'driver' as const };
    const withOne = [mine({ offers: [offer({ bookings: [passenger] })] })];
    expect(comingRides(withOne, at('13:00'))).toHaveLength(1);
    expect(comingRides(withOne, at('13:30'))).toEqual([]);
    expect(comingRides([mine({ offers: [offer({ bookings: [asks] })] })], at('12:00'))).toEqual([]);
  });

  it('lose everything with an event that is cancelled', () => {
    const cancelled = { ...WORSHIP, is_active: false };
    const rides = [mine({ bookings: [there], offers: [offer()] }, cancelled)];
    expect(comingRides(rides, NOW)).toEqual([]);
    expect(openContacts(rides, NOW)).toEqual([]);
  });
});

it('puts past rides in order, the latest event first', () => {
  const rides = [mine({ bookings: [there] }), mine({ offers: [offer()] }, LATER)];
  expect(pastRides(rides, new Date('2027-02-01T12:00:00Z')).map(({ event: { id } }) => id)).toEqual(
    [LATER.id, WORSHIP.id],
  );
});

it('takes each event once, from the list where it belongs by now', () => {
  const old = mine({ bookings: [{ ...back, status: 'pending' }] });
  const fresh = mine({ bookings: [back] });
  expect(allRides([old], [fresh], at('12:00'))).toEqual([fresh]);
  expect(allRides([old], [], at('12:00'))).toEqual([old]);
  expect(allRides([fresh], [old], NOW)).toEqual([fresh]);
});

describe('the next ride', () => {
  it('is the soonest by departure, whatever its state', () => {
    const rides = [
      mine({ bookings: [booking({ departure_at: '2027-01-17T08:00:00-03:00' })] }, LATER),
      mine({ requests: [request({ direction: 'to_event' })], bookings: [back] }),
    ];
    expect(nextRide(rides, NOW)).toMatchObject({ kind: 'request', event: { id: WORSHIP.id } });
    expect(nextRide([], NOW)).toBeNull();
  });

  it('is the way back once the event has started', () => {
    const rides = [mine({ bookings: [there, back] })];
    expect(nextRide(rides, at('08:59'))?.ride.id).toBe(there.id);
    expect(nextRide(rides, at('09:00'))?.ride.id).toBe(back.id);
    expect(nextRide([mine({ bookings: [there] })], at('09:00'))?.ride.id).toBe(there.id);
  });
});

describe('what waits for my answer', () => {
  const rides = [
    mine({
      offers: [
        offer({
          bookings: [
            asks,
            { ...asks, id: id(65) },
            { ...asks, id: id(66), initiated_by: 'driver' },
            { ...asks, id: id(67), status: 'accepted' },
          ],
        }),
      ],
      bookings: [invited, { ...there, status: 'pending' }],
    }),
  ];

  it('counts seat requests on my offers and invitations to me', () => {
    expect(countToAnswer(rides, NOW)).toBe(3);
    expect(countToAnswer([], NOW)).toBe(0);
  });

  it('does not count what nobody can answer any more', () => {
    // The offer has left; the invitation is for the way back.
    expect(countToAnswer(rides, at('08:15'))).toBe(1);
    expect(countToAnswer(rides, at('11:30'))).toBe(0);
    // The event was made shorter; the offer still leaves at its old end.
    const back = offer({ direction: 'from_event', departure_at: LAST, bookings: [asks] });
    const shorter = { ...WORSHIP, ends_at: '2027-01-10T11:00:00-03:00' };
    expect(countToAnswer([mine({ offers: [back] })], at('11:10'))).toBe(1);
    expect(countToAnswer([mine({ offers: [back] }, shorter)], at('11:10'))).toBe(0);
    const closed = [mine({ offers: [offer({ status: 'cancelled', bookings: [asks] })] })];
    expect(countToAnswer(closed, NOW)).toBe(0);
  });
});
