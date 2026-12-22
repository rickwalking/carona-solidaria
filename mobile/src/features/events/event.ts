import type { Direction } from '@/api/generated/model';
import { weeksAhead } from '@/lib/format';
import type { CachedEvent, CachedRides } from '@/lib/query/persistence';
import type { EventFigureKind } from '@/ui';

export type Closed = 'cancelled' | 'ended';

/** Why nobody can arrange rides for the event any more. Null while they can. */
export function closedState(event: CachedEvent, now: Date): Closed | null {
  if (!event.is_active) return 'cancelled';
  return new Date(event.ends_at) <= now ? 'ended' : null;
}

/** The API does not say the kind of an event. The figure is decoration, so the title will do. */
export const figureOf = (title: string): EventFigureKind =>
  title.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().includes('oracao')
    ? 'oracao'
    : 'culto';

export const WEEKS = ['this', 'next', 'later'] as const;
export type Week = (typeof WEEKS)[number];

/** The weeks that have events, in order. A kept list may hold events that are over by now. */
export function groupByWeek(
  events: readonly CachedEvent[],
  now: Date,
): { week: Week; events: CachedEvent[] }[] {
  const weekOf = (event: CachedEvent): Week => {
    const weeks = weeksAhead(new Date(event.starts_at), now);
    return weeks <= 0 ? 'this' : weeks === 1 ? 'next' : 'later';
  };
  const open = events
    .filter((event) => closedState(event, now) === null)
    // One of them may have been moved since the list was loaded.
    .sort((one, other) => Date.parse(one.starts_at) - Date.parse(other.starts_at));
  return WEEKS.map((week) => ({
    week,
    events: open.filter((event) => weekOf(event) === week),
  })).filter((group) => group.events.length > 0);
}

export type Leg = Exclude<Direction, 'round_trip'>;
export const LEGS: readonly Leg[] = ['to_event', 'from_event'];

export type LegStatus =
  | { kind: 'driving' | 'waiting' | 'requested' | 'none' }
  /** `name` is null once that account was deleted. */
  | { kind: 'riding' | 'invited'; name: string | null };

/** The most settled thing that I have for one way. Declined and cancelled ones do not count. */
export function legStatus(rides: CachedRides, leg: Leg): LegStatus {
  const covers = ({ direction }: { direction: Direction }) =>
    direction === leg || direction === 'round_trip';
  const bookings = rides.bookings.filter(covers);
  const pending = bookings.filter(({ status }) => status === 'pending');

  if (rides.offers.some((offer) => covers(offer) && ['open', 'full'].includes(offer.status)))
    return { kind: 'driving' };
  const accepted = bookings.find(({ status }) => status === 'accepted');
  if (accepted) return { kind: 'riding', name: accepted.counterpart.first_name };
  // It waits for my answer, so it comes before what waits for somebody else.
  const invitation = pending.find((booking) => booking.initiated_by === 'driver');
  if (invitation) return { kind: 'invited', name: invitation.counterpart.first_name };
  if (pending.length > 0) return { kind: 'waiting' };
  if (rides.requests.some((request) => covers(request) && request.status === 'open'))
    return { kind: 'requested' };
  return { kind: 'none' };
}

/** What the row of the list says. Only settled things: others count on a driver first. */
export function involvementIn(rides: CachedRides | undefined): 'driver' | 'rider' | null {
  if (!rides) return null;
  const kinds = LEGS.map((leg) => legStatus(rides, leg).kind);
  if (kinds.includes('driving')) return 'driver';
  return kinds.includes('riding') ? 'rider' : null;
}
