import { RefreshSessionResponse } from '@/api/generated/zod/auth/auth.zod';
import { NetworkError } from '@/api/problem';
import { requestWithTimeout } from '@/api/transport';

import { signOut } from './sign-out';
import { getTokens, rotateTokens, sessionEpoch } from './tokens';

export const REFRESH_PATH = '/api/v1/auth/refresh';

const refreshResponseSchema = RefreshSessionResponse.pick({
  access_token: true,
  refresh_token: true,
});

let inFlight: { session: number; result: Promise<string | null> } | null = null;

/**
 * Returns a usable access token, or null when the session is over. Concurrent callers
 * share one request. `rejectedToken` is the one the API answered 401 to: if it was already
 * replaced meanwhile, the current one is returned without another refresh.
 */
export async function refreshAccessToken(rejectedToken: string): Promise<string | null> {
  const tokens = await getTokens();
  if (!tokens) return null;
  if (tokens.access !== rejectedToken) return tokens.access;
  // From here to the assignment nothing awaits, so two callers cannot both start one.
  const session = sessionEpoch();
  if (inFlight?.session === session) return inFlight.result;
  const flight = { session, result: rotate(tokens.refresh) };
  inFlight = flight;
  try {
    return await flight.result;
  } finally {
    if (inFlight === flight) inFlight = null;
  }
}

async function rotate(refresh: string): Promise<string | null> {
  const startedAt = sessionEpoch();
  const response = await requestWithTimeout(REFRESH_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: refresh }),
  });
  if (isTransient(response.status)) {
    // The session may still be valid: keep the tokens and let the caller show "offline".
    throw new NetworkError('refresh-unavailable');
  }
  const parsed = refreshResponseSchema.safeParse(response.ok ? parseJson(response.body) : null);
  if (sessionEpoch() !== startedAt) return null;
  if (!parsed.success) {
    await signOut('expired');
    return null;
  }
  const { access_token: access, refresh_token: rotated } = parsed.data;
  return (await rotateTokens({ access, refresh: rotated }, startedAt)) ? access : null;
}

function isTransient(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
