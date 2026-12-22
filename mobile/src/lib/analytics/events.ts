import { z } from 'zod';

import { KNOWN_PROBLEM_TYPES } from '@/api/problem';

const direction = z.enum(['to_event', 'from_event', 'round_trip']);
const seats = z.enum(['1', '2', '3+']);
const side = z.enum(['driver', 'passenger']);
/** A route pattern such as `/event/[id]`: words and `[params]`, never a value. */
const route = z.string().regex(/^(\/(\([a-z]+\)|[a-z]+(-[a-z]+)*|\[[a-z]+\]|\+[a-z-]+))+$|^\/$/i);

/**
 * Everything the app may say about how it is used (CS-003 plan section 10.1). Choices and
 * small buckets only: no name, contact, id, position, distance or free text. Adding an event
 * is a privacy decision, not only code.
 */
export const EVENTS = {
  onboarding_submitted: z.strictObject({}),
  home_area_set: z.strictObject({ method: z.enum(['gps', 'pin']) }),
  seat_request_sent: z.strictObject({ direction, seats_bucket: seats, with_minors: z.boolean() }),
  ride_request_created: z.strictObject({ direction }),
  offer_created: z.strictObject({ direction, seats_bucket: seats }),
  booking_decided: z.strictObject({
    decision: z.enum(['accepted', 'declined']),
    initiated_by: side,
  }),
  booking_cancelled: z.strictObject({ by: side, late: z.boolean() }),
  /** Only that there was one: never why, about whom or what it said. */
  report_sent: z.strictObject({}),
  push_prompt_result: z.strictObject({ granted: z.boolean() }),
  map_toggled: z.strictObject({}),
  screen_viewed: z.strictObject({ route }),
  error_shown: z.strictObject({
    problem_type: z.enum([...KNOWN_PROBLEM_TYPES, 'network', 'unknown']),
  }),
} as const;

export type EventName = keyof typeof EVENTS;
export type EventParams<N extends EventName> = z.infer<(typeof EVENTS)[N]>;

/** 1, 2, or 3 and more: how many exactly is nobody's business. */
export const seatsBucket = (count: number): z.infer<typeof seats> =>
  count <= 1 ? '1' : count === 2 ? '2' : '3+';
