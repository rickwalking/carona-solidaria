import type { BookingRead } from '@/api/generated/model';
import { endingOf, situationOf } from '@/features/rides/progress';
import {
  bookingFor,
  contactEndsAt,
  departureOf,
  directionsFor,
  freeLegs,
  isInvitation,
  isLate,
} from '@/features/rides/ride';
import { formatPhone, speakPhone } from '@/lib/format';

import { booking, event, id, offer, request, ridesFor } from '../support/rides';

const WORSHIP = event(1, '2027-01-10');
const mine = (things: Parameters<typeof ridesFor>[1]) => ridesFor(WORSHIP, things);

describe('the ways I can ask for', () => {
  it('are those of the offer', () => {
    expect(directionsFor('to_event', undefined)).toEqual({
      offered: ['to_event'],
      taken: {},
      initial: 'to_event',
    });
    expect(directionsFor('round_trip', mine({}))).toEqual({
      offered: ['round_trip', 'to_event', 'from_event'],
      taken: {},
      initial: 'round_trip',
    });
  });

  it('are not those that I ride or drive already', () => {
    expect(directionsFor('round_trip', mine({ bookings: [booking()] }))).toMatchObject({
      taken: {
        round_trip: { leg: 'to_event', taken: 'riding' },
        to_event: { leg: 'to_event', taken: 'riding' },
      },
      initial: 'from_event',
    });
    expect(directionsFor('to_event', mine({ offers: [offer()] }))).toMatchObject({
      taken: { to_event: { taken: 'driving' } },
      initial: null,
    });
  });

  it('count my open request only for another request', () => {
    const rides = mine({ requests: [request({ direction: 'from_event' })] });
    expect(directionsFor('round_trip', rides).initial).toBe('round_trip');
    expect(directionsFor('round_trip', rides, true)).toMatchObject({
      taken: { from_event: { leg: 'from_event', taken: 'requested' } },
      initial: 'to_event',
    });
    const closed = mine({ requests: [request({ status: 'cancelled' })] });
    expect(directionsFor('round_trip', closed, true).taken).toEqual({});
  });

  it('are free when I have nothing for them', () => {
    expect(freeLegs(undefined)).toEqual(['to_event', 'from_event']);
    expect(freeLegs(mine({ bookings: [booking()] }))).toEqual(['from_event']);
    expect(freeLegs(mine({ requests: [request()] }))).toEqual([]);
  });
});

it('has no time for a way back', () => {
  expect(departureOf(booking({ direction: 'from_event' }))).toBe('after_event');
  expect(departureOf(booking())).toEqual(new Date('2027-01-10T08:15:00-03:00'));
});

it('shows the contact until the event ends, and 2 hours more for the way back', () => {
  expect(contactEndsAt(WORSHIP, 'to_event')).toEqual(new Date('2027-01-10T11:30:00-03:00'));
  for (const direction of ['from_event', 'round_trip'] as const) {
    expect(contactEndsAt(WORSHIP, direction)).toEqual(new Date('2027-01-10T13:30:00-03:00'));
  }
});

it('is late less than 2 hours before the departure, only once it is confirmed', () => {
  const at = (time: string) => new Date(`2027-01-10T${time}-03:00`);
  expect(isLate(booking(), at('06:15:00'))).toBe(false);
  expect(isLate(booking(), at('06:15:01'))).toBe(true);
  expect(isLate(booking({ status: 'pending' }), at('08:00:00'))).toBe(false);
});

it('is an invitation when a driver waits for my answer', () => {
  const invited = booking({ status: 'pending', initiated_by: 'driver' });
  expect(isInvitation(invited)).toBe(true);
  expect(isInvitation({ ...invited, role: 'driver' })).toBe(false);
  expect(isInvitation({ ...invited, status: 'accepted' })).toBe(false);
  expect(isInvitation({ ...invited, initiated_by: 'passenger' })).toBe(false);
});

it('finds the ride that answered a request', () => {
  const asked = request({ status: 'matched', direction: 'to_event' });
  const other = booking({ id: id(60) });
  const from = booking({ id: id(61), request_id: asked.id });
  expect(bookingFor(asked, [other, from])).toBe(from);
  expect(bookingFor(asked, [other])).toBe(other);
  expect(bookingFor(asked, [booking({ direction: 'from_event' })])).toBeUndefined();
  expect(bookingFor(asked, [booking({ status: 'cancelled_by_driver' })])).toBeUndefined();
});

describe('how a booking ended', () => {
  it.each<[Partial<BookingRead>, ReturnType<typeof endingOf>]>([
    [{ status: 'pending' }, null],
    [{ status: 'accepted' }, null],
    [{ status: 'completed' }, null],
    [{ status: 'declined' }, 'declinedByDriver'],
    [{ status: 'declined', initiated_by: 'driver' }, 'declinedByYou'],
    [{ status: 'declined', role: 'driver' }, 'declinedByYou'],
    [{ status: 'declined', role: 'driver', initiated_by: 'driver' }, 'declinedByPassenger'],
    [{ status: 'cancelled_by_driver' }, 'cancelledByDriver'],
    [{ status: 'cancelled_by_driver', role: 'driver' }, 'cancelledByYou'],
    [{ status: 'cancelled_by_passenger' }, 'cancelledByYou'],
    [{ status: 'cancelled_by_passenger', role: 'driver' }, 'cancelledByPassenger'],
    [{ status: 'expired' }, 'expired'],
    [{ status: 'expired', initiated_by: 'driver' }, 'expiredInvitation'],
  ])('%j: %s', (changes, expected) => {
    expect(endingOf(booking(changes))).toBe(expected);
  });

  it.each<[Partial<BookingRead>, boolean, ReturnType<typeof situationOf>]>([
    [{ status: 'pending' }, false, 'asked'],
    [{ status: 'pending', initiated_by: 'driver' }, false, 'invited'],
    [{ status: 'accepted' }, false, 'confirmed'],
    [{ status: 'accepted' }, true, 'finished'],
    [{ status: 'completed' }, false, 'finished'],
    [{ status: 'cancelled_by_driver' }, false, 'cancelled'],
    [{ status: 'expired' }, false, 'cancelled'],
  ])('draws %j (over: %s) as %s', (changes, over, expected) => {
    expect(situationOf(booking(changes), over)).toBe(expected);
  });
});

it('writes a phone as it is written here, and reads it digit by digit', () => {
  expect(formatPhone('+5511987654321')).toBe('(11) 98765-4321');
  expect(formatPhone('+551133334444')).toBe('(11) 3333-4444');
  expect(formatPhone('+14155552671')).toBe('+14155552671');
  expect(speakPhone('+5511987654321')).toBe('1 1 9 8 7 6 5 4 3 2 1');
});
