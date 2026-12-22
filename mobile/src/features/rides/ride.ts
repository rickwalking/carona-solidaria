import type {
  BookingRead,
  Direction,
  EventRides,
  OfferRead,
  RequestRead,
} from '@/api/generated/model';
import { LEGS, legStatus, type Leg } from '@/features/events';
import type { CachedEvent } from '@/lib/query/persistence';
import type { Departure } from '@/ui';

export const MAX_PEOPLE = 8;
const HOUR_MS = 60 * 60_000;

export const covers = (direction: Direction, leg: Leg): boolean =>
  direction === leg || direction === 'round_trip';

/** Nobody knows when the event is really over, so a way back has no time. */
export const departureOf = (ride: { direction: Direction; departure_at: string }): Departure =>
  ride.direction === 'from_event' ? 'after_event' : new Date(ride.departure_at);

/**
 * Why I cannot take a leg: I ride or drive it already, or I asked for it. For my own offer also:
 * somebody counts on the leg, or two separate offers cover the way together.
 */
export type Taken = 'riding' | 'driving' | 'requested' | 'inUse' | 'apart';

/** The first leg of this direction that is taken, and how. */
function takenIn(
  rides: EventRides | undefined,
  direction: Direction,
  forRequest: boolean,
): { leg: Leg; taken: Taken } | null {
  if (!rides) return null;
  for (const leg of LEGS.filter((one) => covers(direction, one))) {
    const { kind } = legStatus(rides, leg);
    if (kind === 'riding' || kind === 'driving') return { leg, taken: kind };
    const isRequested = rides.requests.some(
      (request) => request.status === 'open' && covers(request.direction, leg),
    );
    if (forRequest && isRequested) return { leg, taken: 'requested' };
  }
  return null;
}

export interface DirectionChoice {
  /** The legs that the ride has at all. */
  offered: Direction[];
  /** Of those, the ones that I cannot take. */
  taken: Partial<Record<Direction, { leg: Leg; taken: Taken }>>;
  /** What is chosen at first: everything, or what is left of it. Null: nothing is left. */
  initial: Direction | null;
}

/** Which ways I can ask for. A new request (`forRequest`) must not repeat an open one either. */
export function directionsFor(
  offer: Direction,
  rides: EventRides | undefined,
  forRequest = false,
): DirectionChoice {
  const offered: Direction[] = offer === 'round_trip' ? [offer, ...LEGS] : [offer];
  const taken: DirectionChoice['taken'] = {};
  for (const direction of offered) {
    const found = takenIn(rides, direction, forRequest);
    if (found) taken[direction] = found;
  }
  return { offered, taken, initial: offered.find((one) => taken[one] === undefined) ?? null };
}

/**
 * Which ways I can drive. With `offer`, the ways it can change to: a leg that somebody of it asked
 * for or has must stay.
 */
export function directionsToDrive(
  rides: EventRides | undefined,
  offer?: OfferRead,
): DirectionChoice {
  const others = rides && { ...rides, offers: rides.offers.filter(({ id }) => id !== offer?.id) };
  const choice = directionsFor('round_trip', others);
  const inUse = (offer?.bookings ?? []).filter(isActive);
  for (const direction of choice.offered) {
    const leg = LEGS.find(
      (one) => !covers(direction, one) && inUse.some((booking) => covers(booking.direction, one)),
    );
    if (leg) choice.taken[direction] ??= { leg, taken: 'inUse' };
  }
  return offer ? { ...choice, initial: offer.direction } : choice;
}

export const freeSeatsOf = ({ seats_total, seats_taken }: OfferRead): number =>
  Math.max(0, seats_total - seats_taken);

/** Which ways of a request my offers can serve, and with which offer. */
export function directionsToInvite(
  request: Direction,
  offers: readonly OfferRead[],
  seats: number,
): DirectionChoice & { offerFor: (direction: Direction) => OfferRead | undefined } {
  const offerFor = (direction: Direction) => {
    const fitting = offers.filter(
      (offer) => offer.direction === direction || offer.direction === 'round_trip',
    );
    return fitting.find((offer) => freeSeatsOf(offer) >= seats) ?? fitting[0];
  };
  const wanted: Direction[] = request === 'round_trip' ? [request, ...LEGS] : [request];
  const offered = wanted.filter((direction) => offerFor(direction) !== undefined);
  if (offered.length !== 2) {
    return { offered, taken: {}, initial: offered[0] ?? null, offerFor };
  }
  // One offer for each way: an invitation is for one of them.
  const taken = { round_trip: { leg: LEGS[0] ?? 'to_event', taken: 'apart' as const } };
  return { offered: wanted, taken, initial: offered[0] ?? null, offerFor };
}

/** The ways that I have nothing for: no ride, no request and no invitation. */
export const freeLegs = (rides: EventRides | undefined): Leg[] =>
  LEGS.filter((leg) => !rides || legStatus(rides, leg).kind === 'none');

const hasWayBack = (direction: Direction) => direction !== 'to_event';

/** Until when the API shows the contact (EC-T2): the end of the event, 2 hours more to go home. */
export const contactEndsAt = (event: Pick<CachedEvent, 'ends_at'>, direction: Direction): Date =>
  new Date(Date.parse(event.ends_at) + (hasWayBack(direction) ? 2 * HOUR_MS : 0));

/** Leaving this shortly before the departure is noted for the coordinators. */
export function isLate(booking: BookingRead, now: Date): boolean {
  const left = Date.parse(booking.departure_at) - now.getTime();
  return booking.status === 'accepted' && left < 2 * HOUR_MS;
}

/** The warning is for whoever can still be waited for: not once the ride has left. */
export const warnsLate = (booking: BookingRead, now: Date): boolean =>
  isLate(booking, now) && now < new Date(booking.departure_at);

export const isOpenOffer = ({ status }: Pick<OfferRead, 'status'>): boolean =>
  status === 'open' || status === 'full';

/** Before the departure: people can be accepted and invited, and the offer can change. */
export const isRunning = (offer: OfferRead, now: Date): boolean =>
  isOpenOffer(offer) && now < new Date(offer.departure_at);

/** Until the event is over. A way back can end later, as long as people may be under way. */
export const canStillCancel = (
  offer: OfferRead,
  event: Pick<CachedEvent, 'ends_at' | 'is_active'>,
  now: Date,
): boolean => {
  const until = Date.parse(event.ends_at) + (hasWayBack(offer.direction) ? 24 * HOUR_MS : 0);
  return isOpenOffer(offer) && event.is_active && now.getTime() < until;
};

/** Who is taken off when the offer is cancelled. Nobody undoes a way there that is over. */
export const endsWithOffer = (
  booking: BookingRead,
  event: Pick<CachedEvent, 'ends_at'>,
  now: Date,
): boolean => isActive(booking) && (hasWayBack(booking.direction) || now < new Date(event.ends_at));

/** Only with one of these the API shows who asks for a ride. */
export const takesPassengers = (offer: OfferRead, now: Date): boolean =>
  offer.status === 'open' && isRunning(offer, now);

/** Somebody asked me for a seat, and waits for my answer. */
export const waitsForMe = (booking: Pick<BookingRead, 'status' | 'initiated_by'>): boolean =>
  booking.status === 'pending' && booking.initiated_by === 'passenger';

/** Until when the API takes a no-show, after the end of the event (EC-B8). */
const NO_SHOW_MS = 24 * HOUR_MS;

/** Somebody of a confirmed ride did not come: from its departure until a day after the event. */
export const canMarkNoShow = (
  booking: BookingRead,
  event: Pick<CachedEvent, 'ends_at' | 'is_active'>,
  now: Date,
): boolean =>
  booking.status === 'accepted' &&
  event.is_active &&
  now >= new Date(booking.departure_at) &&
  now.getTime() <= Date.parse(event.ends_at) + NO_SHOW_MS;

/** The contact of the other person can be seen: a confirmed ride whose time has not passed. */
export const hasContact = (
  booking: Pick<BookingRead, 'status' | 'direction'>,
  event: Pick<CachedEvent, 'ends_at' | 'is_active'>,
  now: Date,
): boolean =>
  booking.status === 'accepted' && event.is_active && now < contactEndsAt(event, booking.direction);

export const isInvitation = (
  booking: Pick<BookingRead, 'status' | 'initiated_by' | 'role'>,
): boolean =>
  booking.status === 'pending' && booking.initiated_by === 'driver' && booking.role === 'passenger';

export const isActive = ({ status }: BookingRead): boolean =>
  status === 'pending' || status === 'accepted';

/** The ride that answered a request: made from it, or another one that covers it. */
export const bookingFor = (
  request: RequestRead,
  bookings: readonly BookingRead[],
): BookingRead | undefined => {
  const settled = bookings.filter(({ status }) => status === 'accepted' || status === 'completed');
  return (
    settled.find((booking) => booking.request_id === request.id) ??
    settled.find((booking) =>
      LEGS.some((leg) => covers(request.direction, leg) && covers(booking.direction, leg)),
    )
  );
};
