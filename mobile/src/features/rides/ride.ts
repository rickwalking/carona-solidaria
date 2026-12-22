import type { BookingRead, Direction, EventRides, RequestRead } from '@/api/generated/model';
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

/** Why I cannot take a leg: I ride or drive it already, or I asked for it. */
export type Taken = 'riding' | 'driving' | 'requested';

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

export const isInvitation = (booking: BookingRead): boolean =>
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
