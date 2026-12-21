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
] as const;

export type KnownProblemType = (typeof KNOWN_PROBLEM_TYPES)[number];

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
    /** The type as sent. CS-014 reports unknown ones to Sentry. Not for display. */
    readonly rawType: string | undefined,
    readonly title: string | undefined,
    readonly errors: readonly unknown[],
  ) {
    // Only the status and type: a title or field error could carry personal data to Sentry.
    super(`API problem ${status} (${type})`);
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
  // `type` is a URI reference: accept a bare slug or the last segment of a URL.
  const slug = rawType?.split(/[?#]/)[0]?.split(/[/:]/).filter(Boolean).at(-1);
  const type = KNOWN_PROBLEM_TYPES.find((known) => known === slug) ?? 'unknown';
  return new ApiProblem(status, type, rawType, title, errors ?? []);
}

/** i18n key of the message for an error (namespace `errors`). */
export function problemMessageKey(error: unknown) {
  if (error instanceof NetworkError) return 'errors:network' as const;
  if (error instanceof ApiProblem) {
    if (error.type !== 'unknown') return `errors:${error.type}` as const;
    if (error.status === 429) return 'errors:too-many-requests' as const;
  }
  return 'errors:server' as const;
}
