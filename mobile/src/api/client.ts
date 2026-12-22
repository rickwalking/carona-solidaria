import * as Application from 'expo-application';
import { uuid } from 'expo';
import { Platform } from 'react-native';

import { REFRESH_PATH, refreshAccessToken } from '@/lib/session/refresh';
import { reportUnknownProblem } from '@/lib/sentry/report';
import { requestSessionRevalidation } from '@/lib/session/store';
import { getTokens, sessionEpoch } from '@/lib/session/tokens';

import { ApiProblem, isExpectedProblem, parseProblem, type NetworkError } from './problem';
import { requestWithTimeout, type RawResponse } from './transport';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const ME_PATH = '/api/v1/me';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** They say that `/me` has changed. */
const STATUS_PROBLEMS = new Set<string>(['member-not-approved', 'consent-required']);
/** A 401 here is the answer itself, not an expired access token. */
const NO_REFRESH_PATHS = new Set(['/api/v1/auth/sso', REFRESH_PATH]);

/**
 * The only way the app calls the API: orval's generated functions use it as their mutator.
 * Adds the session, refreshes it once on 401 and turns failures into `ApiProblem` or
 * `NetworkError`.
 */
export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = appHeaders(options.headers);
  // Set before the first attempt, so the retry after a refresh reuses it. Mutations sent
  // through `useIdempotentMutation` already carry the key of the user's intent.
  if (!SAFE_METHODS.has(method) && !headers.has(IDEMPOTENCY_HEADER)) {
    headers.set(IDEMPOTENCY_HEADER, uuid.v4());
  }

  const pathname = path.split(/[?#]/)[0] ?? path;
  const send = (token: string | undefined): Promise<RawResponse> => {
    if (token === undefined) headers.delete('Authorization');
    else headers.set('Authorization', `Bearer ${token}`);
    return requestWithTimeout(path, { ...options, method, headers });
  };

  const access = (await getTokens())?.access;
  const session = sessionEpoch();
  let response = await send(access);
  if (response.status === 401 && access !== undefined && !NO_REFRESH_PATHS.has(pathname)) {
    const renewed = session === sessionEpoch() ? await refreshAccessToken(access) : null;
    // Never replay a request under another session: someone else may have signed in.
    if (renewed !== null && session === sessionEpoch()) response = await send(renewed);
  }
  if (response.ok) return parseBody<T>(response);

  const problem = readProblem(response);
  // The member lost (or never had) approval, or withdrew a consent on another phone: re-read
  // `/me`, so the gate can move the user and the profile shows what is missing.
  if (problem.status === 403 && STATUS_PROBLEMS.has(problem.type) && pathname !== ME_PATH) {
    requestSessionRevalidation();
  }
  throw problem;
}

export type PublicAnswer<T> = { changed: false } | { changed: true; body: T; etag: string | null };

/**
 * Reads something public without the session. With the `etag` of an earlier answer the API
 * can say that nothing changed.
 */
export async function fetchPublic<T>(path: string, etag: string | null): Promise<PublicAnswer<T>> {
  const headers = appHeaders();
  if (etag !== null) headers.set('If-None-Match', etag);
  const response = await requestWithTimeout(path, { method: 'GET', headers });
  if (etag !== null && response.status === 304) return { changed: false };
  if (!response.ok) throw readProblem(response);
  return { changed: true, body: parseBody<T>(response), etag: response.etag };
}

function appHeaders(own?: RequestInit['headers']): Headers {
  const headers = new Headers(own);
  headers.set('Accept', 'application/json, application/problem+json');
  headers.set('Accept-Language', 'pt-BR');
  headers.set('X-App-Version', Application.nativeApplicationVersion ?? 'unknown');
  headers.set('X-Platform', Platform.OS);
  return headers;
}

function readProblem(response: RawResponse): ApiProblem {
  const problem = parseProblem(response.status, response.body);
  if (problem.slug !== undefined && !isExpectedProblem(problem)) reportUnknownProblem(problem.slug);
  return problem;
}

/** What a failed call throws, whatever the contract documents. orval reads this name. */
export type ErrorType<_Documented> = ApiProblem | NetworkError;

function parseBody<T>(response: RawResponse): T {
  if (response.body === '') return undefined as T;
  try {
    return JSON.parse(response.body) as T;
  } catch {
    throw new ApiProblem(response.status, 'unknown', undefined, undefined, []);
  }
}
