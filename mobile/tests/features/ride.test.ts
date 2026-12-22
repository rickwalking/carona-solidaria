import type { BookingRead } from '@/api/generated/model';
import { departureAt, fitsEvent, sameDeparture, usualDeparture } from '@/features/rides/departure';
import { endingOf, situationOf } from '@/features/rides/progress';
import {
  bookingFor,
  canMarkNoShow,
  canStillCancel,
  contactEndsAt,
  departureOf,
  directionsFor,
  directionsToDrive,
  directionsToInvite,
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

describe('the ways I can drive', () => {
  it('leave out what I have, but not the offer that changes', () => {
    const own = offer();
    const rides = mine({ offers: [own], bookings: [booking({ direction: 'from_event' })] });
    expect(directionsToDrive(rides).initial).toBeNull();
    expect(directionsToDrive(rides, own)).toMatchObject({
      initial: 'round_trip',
      taken: { from_event: { taken: 'riding' }, round_trip: { taken: 'riding' } },
    });
  });

  it('keep a way that a passenger counts on', () => {
    const own = offer({ bookings: [booking({ role: 'driver', status: 'pending' })] });
    expect(directionsToDrive(mine({ offers: [own] }), own).taken).toEqual({
      from_event: { leg: 'to_event', taken: 'inUse' },
    });
    const free = offer({ bookings: [booking({ role: 'driver', status: 'declined' })] });
    expect(directionsToDrive(mine({ offers: [free] }), free).taken).toEqual({});
  });
});

describe('the ways I can invite for', () => {
  it('are those that the request and the offer share', () => {
    const both = offer();
    const there = offer({ direction: 'to_event' });
    expect(directionsToInvite('round_trip', [both], 1)).toMatchObject({
      offered: ['round_trip', 'to_event', 'from_event'],
      initial: 'round_trip',
    });
    expect(directionsToInvite('round_trip', [there], 1).offered).toEqual(['to_event']);
    expect(directionsToInvite('to_event', [both], 1).offered).toEqual(['to_event']);
    expect(directionsToInvite('from_event', [there], 1)).toMatchObject({
      offered: [],
      initial: null,
    });
  });

  it('are one at a time with an offer for each', () => {
    const there = offer({ direction: 'to_event' });
    const back = offer({ id: id(53), direction: 'from_event' });
    const choice = directionsToInvite('round_trip', [there, back], 1);
    expect(choice).toMatchObject({
      initial: 'to_event',
      taken: { round_trip: { taken: 'apart' } },
    });
    expect(choice.offerFor('from_event')?.id).toBe(back.id);
    expect(choice.offerFor('round_trip')).toBeUndefined();
  });
});

describe('when a ride leaves', () => {
  const at = (time: string, day = '2027-01-10') => new Date(`${day}T${time}:00-03:00`);

  it('is 45 minutes before the event, or soon when that has passed', () => {
    expect(usualDeparture(WORSHIP, at('12:00', '2027-01-05'))).toEqual(at('08:15'));
    expect(usualDeparture(WORSHIP, at('08:21'))).toEqual(at('08:35'));
  });

  it('is on the day of the event', () => {
    expect(departureAt(WORSHIP, { hour: '7', minute: '05' })).toEqual(at('07:05'));
    for (const typed of ['24:00', '8:60', ':30', '8:', '12:00', '23:30'].map((t) => t.split(':'))) {
      expect(departureAt(WORSHIP, { hour: typed[0] ?? '', minute: typed[1] ?? '' })).toBeNull();
    }
  });

  it.each([
    ['to_event', '08:15', '2027-01-10', true],
    ['to_event', '09:00', '2027-01-09', true],
    ['to_event', '08:59', '2027-01-09', false],
    ['round_trip', '11:30', '2027-01-10', false],
    ['from_event', '08:59', '2027-01-10', false],
    ['from_event', '11:30', '2027-01-11', true],
    ['from_event', '11:31', '2027-01-11', false],
  ] as const)(
    'fits the event within the limits of the API: %s %s %s',
    (direction, time, day, is) => {
      const departure_at = at(time, day).toISOString();
      expect(fitsEvent(WORSHIP, { direction, departure_at })).toBe(is);
    },
  );

  it('can be the evening before an event at midnight', () => {
    const vigil = { starts_at: at('00:30').toISOString(), ends_at: at('05:00').toISOString() };
    expect(departureAt(vigil, { hour: '23', minute: '45' })).toEqual(at('23:45', '2027-01-09'));
    expect(departureAt(vigil, { hour: '20', minute: '00' })).toBeNull();
  });
});

it('can be cancelled until the event is over, a way back one day longer', () => {
  const ended = new Date('2027-01-10T12:00:00-03:00');
  const there = offer({ direction: 'to_event' });
  expect(canStillCancel(there, WORSHIP, new Date('2027-01-10T11:00:00-03:00'))).toBe(true);
  expect(canStillCancel(there, WORSHIP, ended)).toBe(false);
  expect(canStillCancel(offer(), WORSHIP, ended)).toBe(true);
  expect(canStillCancel(offer(), WORSHIP, new Date('2027-01-11T12:00:00-03:00'))).toBe(false);
  expect(canStillCancel(offer({ status: 'cancelled' }), WORSHIP, ended)).toBe(false);
});

it.each([
  ['2027-01-10T08:14:59-03:00', {}, true, false],
  ['2027-01-10T08:15:00-03:00', {}, true, true],
  ['2027-01-11T11:30:00-03:00', {}, true, true],
  ['2027-01-11T11:30:01-03:00', {}, true, false],
  ['2027-01-10T09:00:00-03:00', {}, false, false],
  ['2027-01-10T09:00:00-03:00', { status: 'completed' }, true, false],
] as const)('takes a no-show at %s, %j, active %s: %s', (now, changes, is_active, expected) => {
  expect(canMarkNoShow(booking(changes), { ...WORSHIP, is_active }, new Date(now))).toBe(expected);
});

describe('sameDeparture', () => {
  // Starts at 9h and ends at 11h30.
  const from = event(1, '2027-01-10');
  const to = event(2, '2027-01-13', {
    starts_at: '2027-01-13T19:30:00-03:00',
    ends_at: '2027-01-13T21:00:00-03:00',
  });

  it.each([
    ['to_event', '2027-01-10T08:15:00-03:00', '2027-01-13T18:45:00-03:00'],
    ['round_trip', '2027-01-09T20:00:00-03:00', '2027-01-13T06:30:00-03:00'],
    ['from_event', '2027-01-10T11:30:00-03:00', '2027-01-13T21:00:00-03:00'],
    ['from_event', '2027-01-10T11:50:00-03:00', '2027-01-13T21:20:00-03:00'],
  ] as const)('keeps the distance of %s at %s', (direction, departure_at, expected) => {
    expect(sameDeparture(from, { direction, departure_at }, to)).toEqual(new Date(expected));
  });
});
