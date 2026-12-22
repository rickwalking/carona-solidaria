import { getEnv } from '@/lib/config/env';

import { NetworkError } from './problem';

export const REQUEST_TIMEOUT_MS = 15_000;

export interface RawResponse {
  ok: boolean;
  status: number;
  body: string;
  /** Version of the answer, for a conditional request later. */
  etag: string | null;
}

/**
 * One HTTP exchange with our API, body included, within the timeout. Knows nothing about
 * sessions. Never logs: URLs of nearby searches carry coordinates.
 */
export async function requestWithTimeout(path: string, init: RequestInit): Promise<RawResponse> {
  // Only paths: an absolute URL could send the bearer token to another host.
  if (!path.startsWith('/')) throw new TypeError('API requests take a path, not a URL');

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const caller = init.signal;
  const abort = () => controller.abort();
  if (caller?.aborted) abort();
  caller?.addEventListener('abort', abort);

  try {
    const response = await fetch(`${getEnv().apiBaseUrl}${path}`, {
      ...init,
      signal: controller.signal,
    });
    const body = await response.text();
    const etag = response.headers.get('ETag');
    return { ok: response.ok, status: response.status, body, etag };
  } catch (error) {
    if (timedOut) throw new NetworkError('timeout');
    if (caller?.aborted) throw error;
    throw new NetworkError('unreachable');
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', abort);
  }
}
