import type { CachedRides } from '@/lib/query/persistence';

import { hasContact, isInvitation, isOpenOffer, waitsForMe } from './ride';

type RideEvent = CachedRides['event'];
type Offer = CachedRides['offers'][number];
type Booking = CachedRides['bookings'][number];
type Request = CachedRides['requests'][number];

/** One line of "Minhas caronas". `toAnswer`: how many people wait for my answer there. */
export type MyRide = { event: RideEvent; toAnswer: number } & (
  | { kind: 'offer'; ride: Offer }
  | { kind: 'booking'; ride: Booking }
  | { kind: 'request'; ride: Request }
);

export interface RidesOfEvent {
  event: RideEvent;
  rides: MyRide[];
}

const isOver = ({ ends_at, is_active }: RideEvent, now: Date): boolean =>
  !is_active || new Date(ends_at) <= now;

const hasLeft = ({ departure_at }: Offer | Booking, now: Date): boolean =>
  new Date(departure_at) <= now;

/**
 * Whether it belongs to "Próximas". Everything else is history. A confirmed way back stays until
 * its contact ends, 2 hours after the event.
 */
function isComing({ kind, ride, event }: MyRide, now: Date): boolean {
  const over = isOver(event, now);
  switch (kind) {
    case 'offer':
      return (
        isOpenOffer(ride) && (!over || ride.bookings.some((one) => hasContact(one, event, now)))
      );
    case 'booking':
      // Nobody can answer any more once the ride has left.
      return ride.status === 'pending'
        ? !over && !hasLeft(ride, now)
        : hasContact(ride, event, now);
    case 'request':
      return !over && ride.status === 'open';
  }
}

/** Seat requests on my offer, or the invitation itself, while they can be answered. */
const toAnswerOn = (offer: Offer, event: RideEvent, now: Date): number =>
  !isOver(event, now) && isOpenOffer(offer) && !hasLeft(offer, now)
    ? offer.bookings.filter(waitsForMe).length
    : 0;

function ridesIn({ event, offers, bookings, requests }: CachedRides, now: Date): MyRide[] {
  return [
    ...offers.map((ride): MyRide => ({
      kind: 'offer',
      ride,
      event,
      toAnswer: toAnswerOn(ride, event, now),
    })),
    ...bookings.map((ride): MyRide => ({
      kind: 'booking',
      ride,
      event,
      toAnswer: isInvitation(ride) && !isOver(event, now) && !hasLeft(ride, now) ? 1 : 0,
    })),
    // The booking that answered a request stands for both.
    ...requests
      .filter(({ status }) => status !== 'matched')
      .map((ride): MyRide => ({ kind: 'request', ride, event, toAnswer: 0 })),
  ];
}

/** When it leaves. A request has no time of its own: the event says when it is needed. */
const leavesAt = ({ kind, ride, event }: MyRide): number =>
  kind === 'request'
    ? Date.parse(ride.direction === 'from_event' ? event.ends_at : event.starts_at)
    : Date.parse(ride.departure_at);

const byDeparture = (one: MyRide, other: MyRide): number => leavesAt(one) - leavesAt(other);
const startsAt = ({ event }: RidesOfEvent): number => Date.parse(event.starts_at);

const grouped = (
  items: readonly CachedRides[],
  now: Date,
  belongs: (ride: MyRide) => boolean,
): RidesOfEvent[] =>
  items
    .map((mine) => ({ event: mine.event, rides: ridesIn(mine, now).filter(belongs) }))
    .filter(({ rides }) => rides.length > 0);

/**
 * Both lists of the API as one, each event once. An event that ended since the last load is still
 * in the first one, and then its rides are sorted by the clock like all others.
 */
export function allRides(
  coming: readonly CachedRides[],
  past: readonly CachedRides[],
  now: Date,
): CachedRides[] {
  const open = new Set(coming.map(({ event }) => event.id));
  const ended = past.filter(({ event }) => isOver(event, now) || !open.has(event.id));
  const known = new Set(ended.map(({ event }) => event.id));
  return [...coming.filter(({ event }) => !known.has(event.id)), ...ended];
}

const MINUTE = 60_000;

/**
 * Events that ended may leave the first list before the second one has them, or while it cannot
 * be loaded. The clock of a screen is up to a minute behind.
 */
export const endedOf = (items: readonly CachedRides[], now: Date): CachedRides[] =>
  items.filter(
    ({ event }) => event.is_active && Date.parse(event.ends_at) <= now.getTime() + MINUTE,
  );

/** "Próximas": the next event first, and in it what waits for my answer. */
export const comingRides = (items: readonly CachedRides[], now: Date): RidesOfEvent[] =>
  grouped(items, now, (ride) => isComing(ride, now))
    .map(({ event, rides }) => ({
      event,
      rides: rides.sort(
        (one, other) =>
          Number(other.toAnswer > 0) - Number(one.toAnswer > 0) || byDeparture(one, other),
      ),
    }))
    .sort((one, other) => startsAt(one) - startsAt(other));

/** "Anteriores": the latest event first. */
export const pastRides = (items: readonly CachedRides[], now: Date): RidesOfEvent[] =>
  grouped(items, now, (ride) => !isComing(ride, now))
    .map(({ event, rides }) => ({ event, rides: rides.sort(byDeparture) }))
    .sort((one, other) => startsAt(other) - startsAt(one));

/** The way there is behind me once the event has started. */
const isBehind = ({ ride, event }: MyRide, now: Date): boolean =>
  ride.direction === 'to_event' && new Date(event.starts_at) <= now;

/** The soonest by departure, whatever its state. A way there that is behind me only as the last. */
export function nextRide(items: readonly CachedRides[], now: Date): MyRide | null {
  const rides = comingRides(items, now).flatMap((group) => group.rides);
  rides.sort(
    (one, other) =>
      Number(isBehind(one, now)) - Number(isBehind(other, now)) || byDeparture(one, other),
  );
  return rides[0] ?? null;
}

/** For the tab: seat requests on my offers, and invitations to me. */
export const countToAnswer = (items: readonly CachedRides[], now: Date): number =>
  items
    .flatMap((mine) => ridesIn(mine, now))
    .filter((ride) => isComing(ride, now))
    .reduce((sum, { toAnswer }) => sum + toAnswer, 0);

/** My confirmed seats whose contact can still be seen. */
export const openContacts = (items: readonly CachedRides[], now: Date): string[] =>
  items.flatMap(({ event, bookings }) =>
    bookings.filter((booking) => hasContact(booking, event, now)).map(({ id }) => id),
  );
