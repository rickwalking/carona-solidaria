import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { http, HttpResponse } from 'msw';

import { queryClient } from '@/lib/query/client';
import { deleteAccount, endSession, openSession, restoreAccount } from '@/lib/session/account';
import { resolveSession } from '@/lib/session/boot';
import { readCachedMember } from '@/lib/session/member-cache';
import { signOut } from '@/lib/session/sign-out';
import { useSessionStore } from '@/lib/session/store';
import { clearTokens, getTokens, saveTokens } from '@/lib/session/tokens';

import { bearer, meHandler, memberBody, problem, server, url } from '../support/server';
import { signedInAs } from '../support/session';

const LOGOUT = url('/api/v1/auth/logout');
const state = () => useSessionStore.getState();
const revoked: (string | undefined)[] = [];
const logout = () =>
  http.post(LOGOUT, ({ request }) => {
    revoked.push(bearer(request));
    return new HttpResponse(null, { status: 204 });
  });

async function expectNothingLeft(): Promise<void> {
  await expect(getTokens()).resolves.toBeNull();
  await expect(SecureStore.getItemAsync('session.v1')).resolves.toBeNull();
  await expect(AsyncStorage.getAllKeys()).resolves.toEqual([]);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
}

beforeEach(async () => {
  revoked.length = 0;
  await signedInAs('approved');
  await resolveSession();
});

it('revokes the session on the server, then forgets everything', async () => {
  server.use(logout());
  await endSession();
  expect(revoked).toEqual(['a']);
  expect(state()).toMatchObject({
    status: 'anonymous',
    signOutReason: 'user',
    analyticsAllowed: false,
  });
  await expectNothingLeft();
});

it('renews an expired token first, or the server would keep the session', async () => {
  server.use(
    http.post(LOGOUT, ({ request }) => {
      revoked.push(bearer(request));
      return bearer(request) === 'b' ? new HttpResponse(null, { status: 204 }) : problem(401);
    }),
    http.post(url('/api/v1/auth/refresh'), () =>
      HttpResponse.json({
        access_token: 'b',
        refresh_token: 's',
        expires_in: 900,
        needs_onboarding: false,
      }),
    ),
  );
  await endSession();
  expect(revoked).toEqual(['a', 'b']);
  await expectNothingLeft();
});

it.each([
  ['the phone is offline', () => HttpResponse.error()],
  ['the server fails', () => problem(500)],
])('signs out on the phone when %s', async (_why, answer) => {
  server.use(http.post(LOGOUT, answer));
  await endSession();
  expect(state()).toMatchObject({ status: 'anonymous', signOutReason: 'user' });
  await expectNothingLeft();
});

it('does not wait for a server that does not answer', async () => {
  server.use(http.post(LOGOUT, () => new Promise<never>(() => undefined)));
  jest.useFakeTimers();
  const leaving = endSession();
  await jest.advanceTimersByTimeAsync(5_000);
  await leaving;
  jest.useRealTimers();
  expect(state().status).toBe('anonymous');
});

it('leaves a newer session alone when the server answers late', async () => {
  let answer: () => void = () => undefined;
  const asked = new Promise<void>((resolve) => {
    server.use(
      http.post(LOGOUT, async () => {
        resolve();
        await new Promise<void>((done) => (answer = done));
        return new HttpResponse(null, { status: 204 });
      }),
    );
  });
  const leaving = endSession();
  await asked;
  await signOut('expired');
  await saveTokens({ access: 'new', refresh: 'new' });
  answer();
  await leaving;
  await expect(getTokens()).resolves.toEqual({ access: 'new', refresh: 'new' });
});

it('keeps the profile in memory only', async () => {
  server.use(meHandler('approved', undefined, { name: 'Maria Silva', phone: '+5511987654321' }));
  await resolveSession();
  expect(JSON.stringify(queryClient.getQueryCache().getAll()[0]?.state.data)).toContain('Maria');
  const stored = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
  expect(JSON.stringify(stored)).not.toMatch(/Maria|98765/);
});

it('opens a session only with a complete answer', async () => {
  server.use(logout());
  await endSession();
  server.use(http.post(url('/api/v1/auth/sso'), () => HttpResponse.json({ access_token: 'x' })));
  await expect(openSession({ provider: 'google', id_token: 'i' })).rejects.toThrow();
  await expect(getTokens()).resolves.toBeNull();
});

it.each([
  ['the server', () => problem(500), 'Error'],
  ['the connection', () => HttpResponse.error(), 'NetworkError'],
])('fails out loud when %s keeps the new session from its member', async (_who, answer, name) => {
  server.use(logout());
  await endSession();
  server.use(
    http.get(url('/api/v1/me'), answer),
    http.post(url('/api/v1/auth/sso'), () =>
      HttpResponse.json({
        access_token: 'a',
        refresh_token: 'r',
        expires_in: 900,
        needs_onboarding: false,
      }),
    ),
  );
  await expect(openSession({ provider: 'google', id_token: 'i' })).rejects.toMatchObject({ name });
});

it('deletes the account, and says so at sign-in', async () => {
  server.use(http.delete(url('/api/v1/me'), () => new HttpResponse(null, { status: 204 })));
  await deleteAccount({});
  expect(state()).toMatchObject({ status: 'anonymous', signOutReason: 'deleted' });
  await expectNothingLeft();
});

it('stays signed in when the deletion fails', async () => {
  server.use(http.delete(url('/api/v1/me'), () => problem(500)));
  await expect(deleteAccount({})).rejects.toThrow();
  expect(state().status).toBe('approved');
});

it('restores the account to the status it had', async () => {
  server.use(
    meHandler('pending'),
    http.post(url('/api/v1/me/restore'), () => HttpResponse.json(memberBody())),
  );
  await restoreAccount({});
  expect(state()).toMatchObject({ status: 'pending', justRestored: true });
});

it('does not say that the account is restored while the status is unknown', async () => {
  await signedInAs('deletion_requested');
  await resolveSession();
  server.use(
    http.get(url('/api/v1/me'), () => problem(500)),
    http.post(url('/api/v1/me/restore'), () => HttpResponse.json(memberBody())),
  );
  await expect(restoreAccount({})).rejects.toMatchObject({ name: 'NetworkError' });
  expect(state()).toMatchObject({ status: 'deletion_requested', justRestored: false });
});

it('does not tell the next person about a restored account', async () => {
  await signedInAs('deletion_requested');
  await resolveSession();
  server.use(
    http.post(url('/api/v1/me/restore'), async () => {
      await signOut('user');
      return HttpResponse.json(memberBody());
    }),
  );
  await restoreAccount({}).catch(() => undefined);
  expect(state()).toMatchObject({ status: 'anonymous', justRestored: false });
});

it('never takes the last status of another member for a new session', async () => {
  // Storage could not be read at the start, so nobody signed the other member out.
  await clearTokens();
  await resolveSession();
  await expect(readCachedMember()).resolves.not.toBeNull();
  server.use(
    http.get(url('/api/v1/me'), () => problem(500)),
    http.post(url('/api/v1/auth/sso'), () =>
      HttpResponse.json({
        access_token: 'b',
        refresh_token: 's',
        expires_in: 900,
        needs_onboarding: false,
      }),
    ),
  );
  await expect(openSession({ provider: 'google', id_token: 'i' })).rejects.toThrow();
  expect(state()).toMatchObject({ status: 'anonymous', memberId: null });
});
