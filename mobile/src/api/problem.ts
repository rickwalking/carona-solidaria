import { z } from 'zod';

/** Problem types the app reacts to (ux-spec section 11). Anything else is `unknown`. */
export const KNOWN_PROBLEM_TYPES = [
  'member-not-approved',
  'age-below-minimum',
  'provider-unavailable',
  'event-closed',
  'offer-full',
  'already-booked',
  'role-conflict',
  'direction-mismatch',
  'location-required',
  'location-change-limit',
  'consent-required',
  'not-onboarded',
  'deletion-requested',
  'invalid-id-token',
  'invalid-authorization-code',
  'nearby-limit',
  'search-too-far',
  'offer-required',
  'already-requested',
  'pickup-too-far',
  'own-offer',
  'offer-closed',
  'offer-departed',
  'request-closed',
  'invalid-booking-transition',
  'rides-busy',
  'event-already-started',
  'invalid-departure',
  'direction-in-use',
  'seats-below-accepted',
  'no-show-too-early',
  'report-limit',
] as const;

export type KnownProblemType = (typeof KNOWN_PROBLEM_TYPES)[number];

/**
 * Types without a message of their own: the status, or the flow that made the call, already
 * says what to do. They are expected, so they are not reported.
 */
const HANDLED_BY_STATUS = new Set([
  'about:blank',
  'not-authenticated',
  'invalid-refresh-token',
  'rate-limited',
  'validation-error',
  'already-onboarded',
  'consents-missing',
  'consent-version-outdated',
  'deletion-not-requested',
  'restore-window-closed',
  'event-not-found',
  'member-not-found',
  'offer-not-found',
  'request-not-found',
  'booking-not-found',
  'internal-error',
  'database-unavailable',
  'request-in-progress',
]);

/** The member gets a text, and we get a report: the sign-in setup or its nonce may be broken. */
const REPORTED_TOO = new Set<string>(['invalid-id-token', 'invalid-authorization-code']);

const problemSchema = z.object({
  type: z.string().optional().catch(undefined),
  title: z.string().optional().catch(undefined),
  errors: z.array(z.unknown()).optional().catch(undefined),
});

/** An answer from the API that is not a success (RFC 9457 `application/problem+json`). */
export class ApiProblem extends Error {
  override readonly name = 'ApiProblem';

  constructor(
    readonly status: number,
    readonly type: KnownProblemType | 'unknown',
    /** The type as sent. Not for display. */
    readonly rawType: string | undefined,
    readonly title: string | undefined,
    readonly errors: readonly unknown[],
  ) {
    // Only the status and type: a title or field error could carry personal data to Sentry.
    super(`API problem ${status} (${type})`);
  }

  /** The type without the URI around it. */
  get slug(): string | undefined {
    return slugOf(this.rawType);
  }
}

/** No answer at all: offline, DNS, timeout. The request may or may not have been processed. */
export class NetworkError extends Error {
  override readonly name = 'NetworkError';

  constructor(readonly reason: 'timeout' | 'unreachable' | 'refresh-unavailable') {
    super(`Network error (${reason})`);
  }
}

export function parseProblem(status: number, body: string): ApiProblem {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    json = null;
  }
  const { type: rawType, title, errors } = problemSchema.safeParse(json).data ?? {};
  const slug = slugOf(rawType);
  const type = KNOWN_PROBLEM_TYPES.find((known) => known === slug) ?? 'unknown';
  return new ApiProblem(status, type, rawType, title, errors ?? []);
}

/** `type` is a URI reference: accept a bare slug or the last segment of a URL. */
function slugOf(rawType: string | undefined): string | undefined {
  if (rawType === 'about:blank') return rawType;
  return rawType?.split(/[?#]/)[0]?.split(/[/:]/).filter(Boolean).at(-1);
}

export function isExpectedProblem(problem: ApiProblem): boolean {
  if (REPORTED_TOO.has(problem.type)) return false;
  return problem.type !== 'unknown' || HANDLED_BY_STATUS.has(problem.slug ?? '');
}

/**
 * Where the call was made, when the same answer needs other words (ux-spec section 11):
 * `ride` a page of one ride or booking, `driver` a driver with their own offer.
 */
export type ProblemContext = 'ride' | 'driver';

/** What a driver reads about their own offer, or about the person who wants a seat. */
const DRIVER_TYPES = [
  'offer-full',
  'already-booked',
  'already-requested',
  'role-conflict',
  'offer-closed',
  'offer-departed',
] as const;

/** i18n key of the message for an error (namespace `errors`). */
export function problemMessageKey(error: unknown, context?: ProblemContext) {
  if (error instanceof NetworkError) return 'errors:network' as const;
  if (error instanceof ApiProblem) {
    const forDriver = DRIVER_TYPES.find((type) => context === 'driver' && type === error.type);
    if (forDriver) return `errors:driver.${forDriver}` as const;
    if (error.type !== 'unknown') return `errors:${error.type}` as const;
    if (context !== undefined && error.status === 404) return 'errors:ride-gone' as const;
    if (error.status === 429) return 'errors:too-many-requests' as const;
  }
  return 'errors:server' as const;
}

/** Why a screen could not be loaded (ux-spec section 6): it asks for another try. */
export function loadProblemKey(error: unknown) {
  if (error instanceof ApiProblem) {
    if (error.status >= 500) return 'errors:unavailable' as const;
    if (error.status === 429 || error.type !== 'unknown') return problemMessageKey(error);
  }
  return 'errors:load' as const;
}
