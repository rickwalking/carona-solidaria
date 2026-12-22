import type { Direction } from '@/api/generated/model';
import { atTime } from '@/lib/format';
import type { CachedEvent } from '@/lib/query/persistence';

type Times = Pick<CachedEvent, 'starts_at' | 'ends_at'>;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const USUAL_LEAD = 45 * MINUTE;
/** An offer made shortly before the event leaves soon, at a time that is easy to say. */
const SHORT_LEAD = 10 * MINUTE;
const ROUND = 5 * MINUTE;
/** An event right after midnight: the ride leaves on the day before. */
const EVENING_BEFORE = 3 * 60 * MINUTE;

export function usualDeparture({ starts_at }: Times, now: Date): Date {
  const usual = new Date(Date.parse(starts_at) - USUAL_LEAD);
  if (usual > now) return usual;
  return new Date(Math.ceil((now.getTime() + SHORT_LEAD) / ROUND) * ROUND);
}

/**
 * Whether a ride can still leave then: the event may have moved after the offer was made, and the
 * offer keeps its time. The same limits as the API.
 */
export function fitsEvent(
  { starts_at, ends_at }: Times,
  ride: { direction: Direction; departure_at: string },
): boolean {
  const [start, end, leaves] = [starts_at, ends_at, ride.departure_at].map(Date.parse) as [
    number,
    number,
    number,
  ];
  return ride.direction === 'from_event'
    ? leaves >= start && leaves <= end + DAY
    : leaves >= start - DAY && leaves < end;
}

/**
 * When a copy of the offer leaves for the other event, as the API counts it: as long before its
 * start as the old one. A way back alone leaves when the event is over.
 */
export function sameDeparture(
  from: Pick<Times, 'starts_at'>,
  ride: { direction: Direction; departure_at: string },
  to: Times,
): Date {
  if (ride.direction === 'from_event') return new Date(to.ends_at);
  const lead = Date.parse(from.starts_at) - Date.parse(ride.departure_at);
  return new Date(Date.parse(to.starts_at) - lead);
}

export interface TypedTime {
  hour: string;
  minute: string;
}

const numberUpTo = (max: number, text: string): number | null =>
  /^\d{1,2}$/.test(text) && Number(text) <= max ? Number(text) : null;

/** The typed time on the day of the event. Null when nobody can leave then. */
export function departureAt({ starts_at, ends_at }: Times, typed: TypedTime): Date | null {
  const [hour, minute] = [numberUpTo(23, typed.hour), numberUpTo(59, typed.minute)];
  if (hour === null || minute === null) return null;
  const start = new Date(starts_at);
  const thatDay = atTime(start, hour, minute);
  if (thatDay < new Date(ends_at)) return thatDay;
  const dayBefore = atTime(new Date(start.getTime() - DAY), hour, minute);
  return start.getTime() - dayBefore.getTime() <= EVENING_BEFORE ? dayBefore : null;
}
