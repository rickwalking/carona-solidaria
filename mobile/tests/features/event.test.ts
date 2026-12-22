import type { EventRides } from '@/api/generated/model';
import { closedState, groupByWeek, involvementIn, legStatus } from '@/features/events/event';
import { formatDate, isSameDay, weeksAhead } from '@/lib/format';

import { booking, event, NOW, offer, request, ridesFor } from '../support/rides';

const SUNDAY = event(1, '2027-01-10');
const legs = (mine: Partial<EventRides>) => {
  const rides = ridesFor(SUNDAY, mine);
  return [legStatus(rides, 'to_event'), legStatus(rides, 'from_event')];
};
const none = { kind: 'none' };

it.each<[string, Partial<EventRides>, unknown[]]>([
  ['nothing', {}, [none, none]],
  ['a confirmed way there', { bookings: [booking()] }, [{ kind: 'riding', name: 'Marcos' }, none]],
  [
    'both ways with different people',
    {
      bookings: [
        booking(),
        booking({ direction: 'from_event', counterpart: { first_name: null, tile: 1 } }),
      ],
    },
    [
      { kind: 'riding', name: 'Marcos' },
      { kind: 'riding', name: null },
    ],
  ],
  [
    'an invitation, which comes before my own pending question',
    {
      bookings: [
        booking({ status: 'pending' }),
        booking({
          status: 'pending',
          initiated_by: 'driver',
          counterpart: { first_name: 'Paulo', tile: 2 },
        }),
      ],
      requests: [request()],
    },
    [{ kind: 'invited', name: 'Paulo' }, { kind: 'requested' }],
  ],
  [
    'a pending question',
    { bookings: [booking({ status: 'pending' })] },
    [{ kind: 'waiting' }, none],
  ],
  [
    'a full offer',
    { offers: [offer({ status: 'full' })] },
    [{ kind: 'driving' }, { kind: 'driving' }],
  ],
  [
    'an offer one way and a ride the other way',
    { offers: [offer({ direction: 'from_event' })], bookings: [booking()] },
    [{ kind: 'riding', name: 'Marcos' }, { kind: 'driving' }],
  ],
  [
    'only things that are over',
    {
      offers: [offer({ status: 'cancelled' })],
      requests: [request({ status: 'matched' }), request({ status: 'cancelled' })],
      bookings: (
        ['declined', 'expired', 'cancelled_by_driver', 'cancelled_by_passenger'] as const
      ).map((status) => booking({ status, direction: 'round_trip' })),
    },
    [none, none],
  ],
])('knows my status for each way: %s', (_name, mine, expected) => {
  expect(legs(mine)).toEqual(expected);
});

it('names only a settled part in the list', () => {
  expect(involvementIn(undefined)).toBeNull();
  expect(involvementIn(ridesFor(SUNDAY, { requests: [request()] }))).toBeNull();
  expect(involvementIn(ridesFor(SUNDAY, { bookings: [booking()] }))).toBe('rider');
  expect(
    involvementIn(
      ridesFor(SUNDAY, { bookings: [booking()], offers: [offer({ direction: 'from_event' })] }),
    ),
  ).toBe('driver');
});

it('groups by calendar week of the church, from Monday to Sunday', () => {
  const at = (n: number, starts_at: string) =>
    event(n, '2027-01-10', { starts_at, ends_at: '2027-03-01T00:00:00-03:00' });
  const groups = groupByWeek(
    [
      at(1, '2027-01-02T09:00:00-03:00'), // Began last week and still goes on.
      at(2, '2027-01-11T02:59:00Z'), // Sunday 23h59 in São Paulo, Monday in UTC.
      at(3, '2027-01-11T03:00:00Z'), // Monday 0h.
      at(4, '2027-01-18T03:00:00Z'),
      event(5, '2027-01-04'), // Over.
      event(6, '2027-01-08', { is_active: false }),
    ],
    NOW,
  );
  expect(
    groups.map(({ week, events }) => [week, events.map(({ id }) => Number(id.slice(-2)))]),
  ).toEqual([
    ['this', [1, 2]],
    ['next', [3]],
    ['later', [4]],
  ]);
});

it('counts weeks across a new year', () => {
  const newYear = new Date('2026-12-31T12:00:00-03:00');
  expect(weeksAhead(new Date('2027-01-03T12:00:00-03:00'), newYear)).toBe(0);
  expect(weeksAhead(new Date('2027-01-04T12:00:00-03:00'), newYear)).toBe(1);
});

it('is over from its last moment on', () => {
  expect(closedState(SUNDAY, new Date('2027-01-10T11:29:59-03:00'))).toBeNull();
  expect(closedState(SUNDAY, new Date('2027-01-10T11:30:00-03:00'))).toBe('ended');
  expect(closedState({ ...SUNDAY, is_active: false }, NOW)).toBe('cancelled');
});

it('writes dates like the reference screens', () => {
  expect(formatDate(new Date('2027-01-10T09:00:00-03:00'))).toBe('Domingo, 10 de jan.');
  expect(formatDate(new Date('2027-01-06T19:30:00-03:00'))).toBe('Quarta, 6 de jan.');
  const [evening, night] = ['2027-01-11T01:00:00Z', '2027-01-11T04:00:00Z'].map((t) => new Date(t));
  expect(isSameDay(evening!, night!)).toBe(false);
});

it('puts an event that was moved in its place', () => {
  const moved = event(1, '2027-01-09');
  const [week] = groupByWeek([moved, event(2, '2027-01-08')], NOW);
  expect(week?.events.map(({ id }) => id)).toEqual([event(2, '2027-01-08').id, moved.id]);
});
