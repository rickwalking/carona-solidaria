import * as SecureStore from 'expo-secure-store';
import { delay, http, HttpResponse } from 'msw';

import { apiFetch } from '@/api/client';
import { ApiProblem, NetworkError } from '@/api/problem';
import { REQUEST_TIMEOUT_MS } from '@/api/transport';
import { signOut } from '@/lib/session/sign-out';
import { useSessionStore } from '@/lib/session/store';
import { getTokens, resetTokenMemory, saveTokens } from '@/lib/session/tokens';

import { bearer, problem, server, unauthorized, url } from '../support/server';

const REFRESH = url('/api/v1/auth/refresh');
const EVENTS = '/api/v1/events';

/** `/events` accepts only `valid`; refresh swaps `old` for `new` and counts its calls. */
function expiredAccess(options: { valid?: string } = {}) {
  const calls = { refresh: 0, events: 0, refreshBodies: [] as unknown[] };
  server.use(
    http.get(url(EVENTS), ({ request }) => {
      calls.events += 1;
      return bearer(request) === (options.valid ?? 'new-access')
        ? HttpResponse.json({ items: [] })
        : unauthorized();
    }),
    http.post(REFRESH, async ({ request }) => {
      calls.refresh += 1;
      calls.refreshBodies.push(await request.json());
      await delay(20);
      return HttpResponse.json({ access_token: 'new-access', refresh_token: 'new-refresh' });
    }),
  );
  return calls;
}

const signIn = () => saveTokens({ access: 'old-access', refresh: 'old-refresh' });

describe('session handling', () => {
  it('sends the bearer token and the app headers', async () => {
    await signIn();
    let headers = new Headers();
    server.use(
      http.get(url(EVENTS), ({ request }) => {
        headers = request.headers;
        return HttpResponse.json({ ok: true });
      }),
    );
    await expect(apiFetch(EVENTS)).resolves.toEqual({ ok: true });
    expect(headers.get('Authorization')).toBe('Bearer old-access');
    expect(headers.get('Accept-Language')).toBe('pt-BR');
    expect(headers.get('X-App-Version')).toBe('0.1.0');
    expect(headers.get('X-Platform')).toBe('ios');
    expect(headers.has('Idempotency-Key')).toBe(false);
  });

  it('refreshes once for 5 parallel 401s and retries each request once', async () => {
    await signIn();
    const calls = expiredAccess();
    const answers = await Promise.all(Array.from({ length: 5 }, () => apiFetch(EVENTS)));
    expect(answers).toHaveLength(5);
    expect(calls).toMatchObject({ refresh: 1, events: 10 });
    expect(calls.refreshBodies).toEqual([{ refresh_token: 'old-refresh' }]);
    await expect(getTokens()).resolves.toEqual({ access: 'new-access', refresh: 'new-refresh' });
  });

  it('does not refresh again for a 401 that arrives after the refresh finished', async () => {
    await signIn();
    const calls = expiredAccess();
    server.use(
      http.get(url('/api/v1/slow'), async ({ request }) => {
        const token = bearer(request);
        if (token === 'new-access') return HttpResponse.json({ ok: true });
        await delay(120);
        return unauthorized();
      }),
    );
    const slow = apiFetch('/api/v1/slow');
    await apiFetch(EVENTS);
    await expect(slow).resolves.toEqual({ ok: true });
    expect(calls.refresh).toBe(1);
  });

  it('retries only once when the new token is refused too', async () => {
    await signIn();
    const calls = expiredAccess({ valid: 'never' });
    await expect(apiFetch(EVENTS)).rejects.toMatchObject({ status: 401 });
    expect(calls).toMatchObject({ refresh: 1, events: 2 });
  });

  it.each([400, 401, 403])('signs out when the refresh is refused with %i', async (status) => {
    await signIn();
    server.use(
      http.get(url(EVENTS), unauthorized),
      http.post(REFRESH, () => problem(status)),
    );
    await expect(apiFetch(EVENTS)).rejects.toMatchObject({ status: 401 });
    expect(useSessionStore.getState()).toMatchObject({
      status: 'anonymous',
      signOutReason: 'expired',
      tokensPresent: false,
    });
    resetTokenMemory();
    await expect(getTokens()).resolves.toBeNull();
  });

  it.each(['{}', 'not json'])('signs out when the refresh answer is unusable: %s', async (body) => {
    await signIn();
    server.use(
      http.get(url(EVENTS), unauthorized),
      http.post(REFRESH, () => new HttpResponse(body)),
    );
    await expect(apiFetch(EVENTS)).rejects.toBeInstanceOf(ApiProblem);
    expect(useSessionStore.getState().signOutReason).toBe('expired');
  });

  it.each([
    ['503', () => problem(503)],
    ['429', () => problem(429)],
    ['no connection', () => HttpResponse.error()],
  ])('keeps the session when the refresh could not be decided (%s)', async (_name, answer) => {
    await signIn();
    server.use(http.get(url(EVENTS), unauthorized), http.post(REFRESH, answer));
    await expect(apiFetch(EVENTS)).rejects.toBeInstanceOf(NetworkError);
    await expect(getTokens()).resolves.toMatchObject({ refresh: 'old-refresh' });
    expect(useSessionStore.getState().signOutReason).toBeNull();
  });

  it('does not bring a session back when the user signs out during a refresh', async () => {
    await signIn();
    expiredAccess();
    const request = apiFetch(EVENTS);
    await delay(15);
    await signOut('user');
    await expect(request).rejects.toMatchObject({ status: 401 });
    resetTokenMemory();
    await expect(getTokens()).resolves.toBeNull();
    expect(useSessionStore.getState().signOutReason).toBe('user');
  });

  it('never replays a request under the next session', async () => {
    await signIn();
    const seen: (string | undefined)[] = [];
    server.use(
      http.post(url('/api/v1/offers'), async ({ request }) => {
        seen.push(bearer(request));
        await delay(40);
        return unauthorized();
      }),
    );
    const request = apiFetch('/api/v1/offers', { method: 'POST', body: '{}' });
    await delay(15);
    await signOut('user');
    await saveTokens({ access: 'other-member', refresh: 'other-refresh' });
    await expect(request).rejects.toMatchObject({ status: 401 });
    expect(seen).toEqual(['old-access']);
    await expect(getTokens()).resolves.toMatchObject({ access: 'other-member' });
  });

  it('gives each session its own refresh', async () => {
    await signIn();
    const refreshes: unknown[] = [];
    server.use(
      http.get(url(EVENTS), ({ request }) =>
        bearer(request) === 'b-new' ? HttpResponse.json({ ok: true }) : unauthorized(),
      ),
      http.post(REFRESH, async ({ request }) => {
        const { refresh_token: token } = (await request.json()) as { refresh_token: string };
        refreshes.push(token);
        await delay(token === 'b' ? 150 : 60);
        return HttpResponse.json({ access_token: `${token}-new`, refresh_token: `${token}-2` });
      }),
    );
    const old = expect(apiFetch(EVENTS)).rejects.toMatchObject({ status: 401 });
    await delay(25);
    await signOut('user');
    await saveTokens({ access: 'b-old', refresh: 'b' });
    const first = apiFetch(EVENTS);
    await old;
    await delay(20);
    // The old refresh has ended; this one must still join the refresh of the new session.
    await expect(Promise.all([first, apiFetch(EVENTS)])).resolves.toHaveLength(2);
    expect(refreshes).toEqual(['old-refresh', 'b']);
  });

  it('writes the rotated tokens again when the first write fails', async () => {
    await signIn();
    expiredAccess();
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error('keystore'));
    await apiFetch(EVENTS);
    resetTokenMemory();
    await expect(getTokens()).resolves.toEqual({ access: 'new-access', refresh: 'new-refresh' });
  });

  it('continues with the new token when it cannot be stored', async () => {
    await signIn();
    expiredAccess();
    jest
      .mocked(SecureStore.setItemAsync)
      .mockRejectedValueOnce(new Error('keystore'))
      .mockRejectedValueOnce(new Error('keystore'));
    await expect(apiFetch(EVENTS)).resolves.toEqual({ items: [] });
    await expect(getTokens()).resolves.toMatchObject({ access: 'new-access' });
  });

  it('does not refresh without a session or for the sign-in call itself', async () => {
    const calls = expiredAccess();
    await expect(apiFetch(EVENTS)).rejects.toMatchObject({ status: 401 });
    await signIn();
    server.use(http.post(url('/api/v1/auth/sso'), unauthorized));
    await expect(apiFetch('/api/v1/auth/sso', { method: 'POST' })).rejects.toMatchObject({
      status: 401,
    });
    expect(calls.refresh).toBe(0);
  });

  it('asks for a new status when a 403 says that it changed, and only then', async () => {
    server.use(
      http.get(url(EVENTS), () => problem(403, 'https://api.test/problems/member-not-approved')),
      http.get(url('/api/v1/other'), () => problem(403, 'forbidden')),
      http.get(url('/api/v1/me'), () => problem(403, 'member-not-approved')),
    );
    await expect(apiFetch('/api/v1/other')).rejects.toMatchObject({ type: 'unknown' });
    await expect(apiFetch('/api/v1/me')).rejects.toBeInstanceOf(ApiProblem);
    expect(useSessionStore.getState().revalidations).toBe(0);
    await expect(apiFetch(EVENTS)).rejects.toMatchObject({ type: 'member-not-approved' });
    expect(useSessionStore.getState().revalidations).toBe(1);
    server.use(http.get(url(EVENTS), () => problem(403, 'consent-required')));
    await expect(apiFetch(EVENTS)).rejects.toMatchObject({ type: 'consent-required' });
    expect(useSessionStore.getState().revalidations).toBe(2);
  });

  it('keeps tokens in secure storage only', async () => {
    await signIn();
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      'session.v1',
      expect.stringContaining('old-access'),
      { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK },
    );
    expect(JSON.stringify(useSessionStore.getState())).not.toContain('old-');
  });
});

describe('idempotency', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'reuses one key across the retry of a %s',
    async (m) => {
      await signIn();
      expiredAccess();
      const keys: (string | null)[] = [];
      server.use(
        http.all(url('/api/v1/offers'), ({ request }) => {
          keys.push(request.headers.get('Idempotency-Key'));
          return bearer(request) === 'new-access'
            ? new HttpResponse(null, { status: 204 })
            : unauthorized();
        }),
      );
      await expect(apiFetch('/api/v1/offers', { method: m })).resolves.toBeUndefined();
      expect(keys).toHaveLength(2);
      expect(keys[0]).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
      expect(keys[1]).toBe(keys[0]);
    },
  );
});

describe('failures', () => {
  it('reports a timeout as a network error', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
    try {
      let reached: () => void = () => undefined;
      const arrived = new Promise<void>((resolve) => (reached = resolve));
      server.use(
        http.get(url(EVENTS), () => {
          reached();
          return new Promise<never>(() => undefined);
        }),
      );
      const failure = expect(apiFetch(EVENTS)).rejects.toMatchObject({ reason: 'timeout' });
      await arrived;
      jest.advanceTimersByTime(REQUEST_TIMEOUT_MS);
      await failure;
    } finally {
      jest.useRealTimers();
    }
  });

  it('passes on a cancellation by the caller', async () => {
    server.use(http.get(url(EVENTS), () => HttpResponse.json({})));
    const controller = new AbortController();
    controller.abort();
    const failure = apiFetch(EVENTS, { signal: controller.signal });
    await expect(failure).rejects.toThrow();
    await expect(failure).rejects.not.toBeInstanceOf(NetworkError);
  });

  it('never sends a request to another host', async () => {
    await signIn();
    await expect(apiFetch('https://evil.test/')).rejects.toThrow('path');
  });

  it('treats an unreadable success body as a problem', async () => {
    server.use(http.get(url(EVENTS), () => new HttpResponse('<html>')));
    await expect(apiFetch(EVENTS)).rejects.toBeInstanceOf(ApiProblem);
  });
});
