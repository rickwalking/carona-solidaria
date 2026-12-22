import AsyncStorage from '@react-native-async-storage/async-storage';
import { waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { http, HttpResponse } from 'msw';

import { getEnv } from '@/lib/config/env';
import { openLink, usePendingLink } from '@/lib/linking';
import { forgetDevice, openDevice, removeDevice } from '@/lib/notifications/device';
import { queryClient } from '@/lib/query/client';
import {
  deleteAccount,
  endSession,
  openSession,
  restoreAccount,
  withdrawMembership,
} from '@/lib/session/account';
import { resolveSession } from '@/lib/session/boot';
import { readCachedMember } from '@/lib/session/member-cache';
import { signOut } from '@/lib/session/sign-out';
import { useSessionStore } from '@/lib/session/store';
import { clearTokens, getTokens, saveTokens } from '@/lib/session/tokens';

import { push, tokenFor } from '../support/push';
import { bearer, MEMBER_ID, meHandler, memberBody, problem, server, url } from '../support/server';
import { signedInAs } from '../support/session';
import { settle } from '../support/time';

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

describe('the push token of this phone', () => {
  const DEVICES = url('/api/v1/me/devices');
  const calls: string[] = [];
  const done = () => new HttpResponse(null, { status: 204 });
  const note = (what: string) => async (info: { request: Request }) => {
    const body = await info.request.text();
    calls.push([what, bearer(info.request), body].filter(Boolean).join(' '));
    return done();
  };
  const REMOVED = `remove a {"expo_push_token":"${tokenFor('native-1')}"}`;

  beforeEach(async () => {
    calls.length = 0;
    Object.assign(getEnv(), { eas: { projectId: 'project' } });
    push.set({ status: 'granted' });
    server.use(
      http.post(DEVICES, done),
      http.delete(DEVICES, note('remove')),
      http.post(LOGOUT, note('logout')),
      http.delete(url('/api/v1/me'), note('delete')),
    );
    await openDevice();
  });
  afterEach(async () => {
    await forgetDevice();
    delete getEnv().eas;
  });

  it('is removed at sign-out while the session is still valid', async () => {
    await endSession();
    expect(calls).toEqual([REMOVED, 'logout a']);
    await expectNothingLeft();
  });

  it('is removed before the account is deleted', async () => {
    await deleteAccount({});
    expect(calls).toEqual([REMOVED, 'delete a']);
    await expectNothingLeft();
  });

  it.each([
    ['there is no network', () => HttpResponse.error()],
    ['the server fails', () => problem(500)],
    ['the session is over', () => problem(401)],
  ])('does not keep the member from leaving when %s', async (_why, answer) => {
    server.use(
      http.delete(DEVICES, answer),
      http.post(LOGOUT, answer),
      http.post(url('/api/v1/auth/refresh'), answer),
    );
    await endSession();
    expect(state()).toMatchObject({ status: 'anonymous', signOutReason: 'user' });
    await expect(getTokens()).resolves.toBeNull();
    expect(JSON.stringify(await AsyncStorage.multiGet(await AsyncStorage.getAllKeys()))).toBe(
      '[["push-registered.v1","1"]]',
    );
  });

  it('leaves time to end the session when its removal gets no answer', async () => {
    server.use(http.delete(DEVICES, () => new Promise<never>(() => undefined)));
    jest.useFakeTimers();
    const leaving = endSession();
    await jest.advanceTimersByTimeAsync(5_000);
    await leaving;
    // The request gives up too, or the next change of the device would wait for it.
    await jest.advanceTimersByTimeAsync(15_000);
    jest.useRealTimers();
    expect(calls).toEqual(['logout a']);
    expect(state().status).toBe('anonymous');
  });

  it('is removed before the consent that the account rests on is withdrawn', async () => {
    server.use(http.delete(url('/api/v1/me/consents/church_membership'), note('withdraw')));
    await withdrawMembership({});
    expect(calls).toEqual([REMOVED, 'withdraw a']);
  });

  it.each([
    ['approved', 1],
    ['suspended', 0],
  ])('after a failed withdrawal follows the account: %s', async (status, times) => {
    let registered = 0;
    server.use(
      http.delete(url('/api/v1/me/consents/church_membership'), () => problem(500)),
      http.post(DEVICES, () => {
        registered += 1;
        return done();
      }),
      meHandler(status),
    );
    await expect(withdrawMembership({})).rejects.toThrow();
    await resolveSession();
    await waitFor(() => expect(state().status).toBe(status));
    await settle();
    // Behind everything that was waiting.
    await removeDevice().catch(() => undefined);
    expect(registered).toBe(times);
  });

  it('stays away when the member signs out after a withdrawal that failed', async () => {
    let registered = 0;
    let answer: () => void = () => undefined;
    server.use(
      http.delete(url('/api/v1/me/consents/church_membership'), () => problem(500)),
      http.post(DEVICES, () => {
        registered += 1;
        return done();
      }),
      http.get(url('/api/v1/me'), async () => {
        await new Promise<void>((next) => (answer = next));
        return HttpResponse.json(memberBody());
      }),
      http.post(LOGOUT, () => new Promise<never>(() => undefined)),
    );
    await expect(withdrawMembership({})).rejects.toThrow();
    await settle();
    void endSession();
    answer();
    await settle();
    expect(state().status).toBe('approved');
    expect(registered).toBe(0);
    await signOut('user');
  });

  it('comes back when the account was not deleted', async () => {
    let registered = 0;
    server.use(
      http.delete(url('/api/v1/me'), () => problem(500)),
      http.post(DEVICES, () => {
        registered += 1;
        return done();
      }),
    );
    await expect(deleteAccount({})).rejects.toThrow();
    await waitFor(() => expect(registered).toBe(1));
    expect(calls).toEqual([REMOVED]);
  });
});

it('drops a waiting link, so the next person never gets it', async () => {
  useSessionStore.setState({ status: 'pending' });
  openLink({ ref_type: 'event', ref_id: MEMBER_ID });
  server.use(logout());
  await endSession();
  expect(usePendingLink.getState().link).toBeNull();
  await expectNothingLeft();
});
