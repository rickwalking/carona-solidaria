import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { delay, http, HttpResponse } from 'msw';

import { getEnv } from '@/lib/config/env';
import { queryClient } from '@/lib/query/client';
import { resolveSession } from '@/lib/session/boot';
import { signOut } from '@/lib/session/sign-out';
import { initialSessionState, useSessionStore } from '@/lib/session/store';
import { getTokens, resetTokenMemory, saveTokens } from '@/lib/session/tokens';

import { setMockSession } from '../support/env';
import { MEMBER_ID, meHandler, problem, server, url } from '../support/server';

const ME = url('/api/v1/me');
const state = () => useSessionStore.getState();
const signIn = () => saveTokens({ access: 'a', refresh: 'r' });
const offline = () => server.use(http.get(ME, () => HttpResponse.error()));

it('is anonymous without tokens', async () => {
  await resolveSession();
  expect(state()).toMatchObject({ status: 'anonymous', tokensPresent: false });
});

it.each(['pending', 'rejected', 'suspended', 'deletion_requested', 'approved'])(
  'reads the status %s from /me',
  async (status) => {
    await signIn();
    server.use(meHandler(status));
    await resolveSession();
    expect(state()).toMatchObject({ status, tokensPresent: true, offline: false });
  },
);

it('sends a member who did not finish onboarding there', async () => {
  await signIn();
  server.use(meHandler('pending', undefined, true));
  await resolveSession();
  expect(state().status).toBe('needs_onboarding');
});

it('signs out when the session expired', async () => {
  await signIn();
  server.use(
    meHandler('approved', []),
    http.post(url('/api/v1/auth/refresh'), () => problem(401)),
  );
  await resolveSession();
  expect(state()).toMatchObject({ status: 'anonymous', signOutReason: 'expired' });
});

it('signs out when /me refuses even a renewed token', async () => {
  await signIn();
  server.use(
    meHandler('approved', []),
    http.post(url('/api/v1/auth/refresh'), () =>
      HttpResponse.json({ access_token: 'b', refresh_token: 's' }),
    ),
  );
  await resolveSession();
  expect(state()).toMatchObject({ status: 'anonymous', signOutReason: 'expired' });
  await expect(getTokens()).resolves.toBeNull();
});

it('starts offline from the last status, and keeps the session', async () => {
  await signIn();
  server.use(meHandler('approved'));
  await resolveSession();
  useSessionStore.setState({ status: 'booting' });
  offline();
  await resolveSession();
  expect(state()).toMatchObject({
    status: 'approved',
    memberId: MEMBER_ID,
    offline: true,
    tokensPresent: true,
  });
});

describe('when /me takes long', () => {
  /** `/me` answers only when the test says so, however slow the machine is. */
  function holdAnswer(status: string) {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(ME, async () => {
        await held;
        return HttpResponse.json({ id: MEMBER_ID, status });
      }),
    );
    return release;
  }

  it('goes on with the last status after two seconds, and is corrected by the answer', async () => {
    await signIn();
    server.use(meHandler('approved'));
    await resolveSession();
    useSessionStore.setState(initialSessionState, true);
    const release = holdAnswer('suspended');
    const startedAt = Date.now();
    const running = resolveSession();
    const seen = new Promise<number>((resolve) => {
      const stop = useSessionStore.subscribe(() => {
        stop();
        resolve(Date.now() - startedAt);
      });
    });
    expect(await seen).toBeGreaterThanOrEqual(1_990);
    expect(state()).toMatchObject({ status: 'approved', memberId: MEMBER_ID, offline: false });
    release();
    await running;
    expect(state().status).toBe('suspended');
  }, 30_000);

  it.each([
    ['a sign-out', 'anonymous'],
    ['the answer', 'suspended'],
  ])(
    'does not put the last status over %s that came meanwhile',
    async (what, status) => {
      await signIn();
      server.use(meHandler('approved'));
      await resolveSession();
      useSessionStore.setState(initialSessionState, true);
      const release = holdAnswer('suspended');
      let readStorage = (_stored: string) => undefined as void;
      const stored = (await AsyncStorage.getItem('session.member.v1')) ?? '';
      const reading = new Promise<void>((started) => {
        jest.mocked(AsyncStorage.getItem).mockImplementationOnce(() => {
          started();
          return new Promise<string>((resolve) => {
            readStorage = resolve;
          });
        });
      });
      const running = resolveSession();
      await reading;
      if (what === 'a sign-out') {
        await signOut('user');
      } else {
        release();
        await running;
      }
      readStorage(stored);
      await delay(20);
      expect(state().status).toBe(status);
      release();
      await running;
      expect(state().status).toBe(status);
    },
    30_000,
  );

  it('keeps waiting when no status is known', async () => {
    await signIn();
    const release = holdAnswer('approved');
    const running = resolveSession();
    await delay(2_200);
    expect(state().status).toBe('booting');
    release();
    await running;
    expect(state().status).toBe('approved');
  }, 30_000);
});

it('shows sign-in when offline with no known status', async () => {
  await signIn();
  await AsyncStorage.setItem('session.member.v1', 'nonsense');
  offline();
  await resolveSession();
  expect(state()).toMatchObject({ status: 'anonymous', offline: true, tokensPresent: true });
});

it('keeps the current status when a re-read fails on the server side', async () => {
  await signIn();
  useSessionStore.setState({ status: 'approved' });
  server.use(http.get(ME, () => problem(500)));
  await resolveSession();
  expect(state()).toMatchObject({ status: 'approved', offline: false });
});

it('ignores an answer that arrives after signing out', async () => {
  await signIn();
  server.use(
    http.get(ME, async () => {
      await delay(30);
      return HttpResponse.json({ id: MEMBER_ID, status: 'approved' });
    }),
  );
  const running = resolveSession();
  await delay(5);
  await signOut('user');
  await running;
  expect(state()).toMatchObject({ status: 'anonymous', signOutReason: 'user' });
});

it('reads /me again when asked while a read is running', async () => {
  await signIn();
  const answers = ['approved', 'suspended'];
  server.use(
    http.get(ME, async () => {
      const status = answers.shift();
      await delay(20);
      return HttpResponse.json({ id: MEMBER_ID, status });
    }),
  );
  await Promise.all([resolveSession(), resolveSession(), resolveSession()]);
  expect(state().status).toBe('suspended');
  expect(answers).toHaveLength(0);
});

it.each(['not json', '{"access":""}'])('drops unreadable stored tokens: %s', async (stored) => {
  await SecureStore.setItemAsync('session.v1', stored);
  resetTokenMemory();
  await expect(getTokens()).resolves.toBeNull();
  await expect(SecureStore.getItemAsync('session.v1')).resolves.toBeNull();
});

it('leaves nothing of the member behind after signing out', async () => {
  await signIn();
  server.use(meHandler('approved'));
  await resolveSession();
  queryClient.setQueryData(['me'], { name: 'Maria' });
  await expect(AsyncStorage.getAllKeys()).resolves.toHaveLength(1);
  await signOut('user');
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  await expect(AsyncStorage.getAllKeys()).resolves.toHaveLength(0);
});

it('keeps the stored session when storage fails to answer', async () => {
  await signIn();
  resetTokenMemory();
  jest
    .mocked(SecureStore.getItemAsync)
    .mockRejectedValueOnce(new Error('locked'))
    .mockRejectedValueOnce(new Error('locked'));
  await expect(getTokens()).resolves.toBeNull();
  await expect(getTokens()).resolves.toEqual({ access: 'a', refresh: 'r' });
});

it.each([1, 2])('does not come back after a sign-out whose delete failed %i times', async (n) => {
  await signIn();
  for (let i = 0; i < n; i += 1) {
    jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(new Error('keystore'));
  }
  await signOut('user');
  expect(state().status).toBe('anonymous');
  // Deleted on the second try, or overwritten when that fails too.
  await expect(SecureStore.getItemAsync('session.v1')).resolves.toBe(n === 1 ? null : '');
  resetTokenMemory();
  await expect(getTokens()).resolves.toBeNull();
});

it.each([
  [true, false, true],
  [true, true, false],
  // The API does not say who is a test member yet, so nobody is measured.
  [true, undefined, false],
  [false, false, false],
])('with consent %s and is_test %s allows analytics: %s', async (active, isTest, allowed) => {
  await signIn();
  server.use(
    http.get(ME, () =>
      HttpResponse.json({
        id: MEMBER_ID,
        status: 'approved',
        consents: [
          { kind: 'terms', active: true },
          { kind: 'analytics', active },
        ],
        is_test: isTest,
      }),
    ),
  );
  await resolveSession();
  expect(state().analyticsAllowed).toBe(allowed);
  await signOut('user');
  expect(state()).toMatchObject({ analyticsAllowed: false, memberId: null });
});

describe('mocked session (until CS-015)', () => {
  it.each(['anonymous', 'pending', 'approved'])('opens as %s without the API', async (status) => {
    setMockSession(status);
    await resolveSession();
    expect(state().status).toBe(status);
  });

  it.each(['preview', 'production'] as const)('is ignored in a %s build', async (variant) => {
    setMockSession('approved');
    Object.assign(getEnv(), { variant });
    await resolveSession();
    Object.assign(getEnv(), { variant: 'development' });
    expect(state().status).toBe('anonymous');
  });

  it('is ignored in a release bundle', async () => {
    setMockSession('approved');
    const flags = globalThis as unknown as { __DEV__: boolean };
    flags.__DEV__ = false;
    await resolveSession();
    flags.__DEV__ = true;
    expect(state().status).toBe('anonymous');
  });
});
