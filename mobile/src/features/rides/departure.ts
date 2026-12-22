import { atTime } from '@/lib/format';
import type { CachedEvent } from '@/lib/query/persistence';

type Times = Pick<CachedEvent, 'starts_at' | 'ends_at'>;

const MINUTE = 60_000;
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
  const dayBefore = atTime(new Date(start.getTime() - 24 * 60 * MINUTE), hour, minute);
  return start.getTime() - dayBefore.getTime() <= EVENING_BEFORE ? dayBefore : null;
}
