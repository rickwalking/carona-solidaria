import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { onlineManager } from '@tanstack/react-query';
import * as Apple from 'expo-apple-authentication';
import { http, HttpResponse } from 'msw';
import { Platform } from 'react-native';

import { NetworkError } from '@/api/problem';
import { getEnv } from '@/lib/config/env';
import { useSessionStore } from '@/lib/session/store';
import { getTokens } from '@/lib/session/tokens';
import { isAppleAvailable, isProviderDown, signInWith } from '@/lib/sign-in';
import { SignInUnavailableError } from '@/lib/sign-in/errors';

import { meHandler, problem, server, url } from '../support/server';

const mockNonce = { raw: 'r'.repeat(32), sha256: 'h'.repeat(64) };
jest.mock('@/lib/sign-in/nonce', () => ({ createNonce: jest.fn(async () => mockNonce) }));

const google = jest.mocked(GoogleSignin);
const apple = jest.mocked(Apple);
const bodies: unknown[] = [];
const onName = jest.fn();

const googleAnswer = (idToken: string | null = 'google-id') =>
  ({
    type: 'success',
    data: { idToken, user: { name: 'Maria Silva' }, scopes: [], serverAuthCode: null },
  }) as unknown as Awaited<ReturnType<typeof GoogleSignin.signIn>>;

const appleAnswer = (changes: object = {}) =>
  ({
    identityToken: 'apple-id',
    authorizationCode: 'apple-code',
    fullName: { givenName: 'Maria', familyName: 'Silva' },
    ...changes,
  }) as unknown as Apple.AppleAuthenticationCredential;

beforeEach(() => {
  bodies.length = 0;
  onName.mockReset();
  Object.assign(getEnv(), { googleWebClientId: 'web-client', googleIosClientId: 'ios-client' });
  server.use(
    meHandler('approved'),
    http.post(url('/api/v1/auth/sso'), async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({
        access_token: 'a1',
        refresh_token: 'r1',
        expires_in: 900,
        needs_onboarding: false,
      });
    }),
  );
});
afterEach(() => {
  Object.assign(getEnv(), { googleWebClientId: undefined, googleIosClientId: undefined });
  jest.restoreAllMocks();
});

const onAndroid = () => jest.replaceProperty(Platform, 'OS', 'android');

describe('Google', () => {
  it('sends only the token on Android, and opens the session', async () => {
    onAndroid();
    google.signIn.mockResolvedValueOnce(googleAnswer());
    // The name comes first: the session opens the form that shows it.
    onName.mockImplementation(() => expect(useSessionStore.getState().status).not.toBe('approved'));
    await signInWith('google', onName);
    expect(onName.mock.calls).toEqual([['Maria Silva']]);
    expect(google.signIn).toHaveBeenCalledWith({});
    expect(bodies).toEqual([{ provider: 'google', id_token: 'google-id' }]);
    await expect(getTokens()).resolves.toEqual({ access: 'a1', refresh: 'r1' });
    expect(useSessionStore.getState().status).toBe('approved');
  });

  it('gives Google the hash of the nonce on iOS, and the API the nonce itself', async () => {
    google.signIn.mockResolvedValueOnce(googleAnswer());
    await signInWith('google', onName);
    expect(google.signIn).toHaveBeenCalledWith({ nonce: mockNonce.sha256 });
    expect(bodies).toEqual([{ provider: 'google', id_token: 'google-id', nonce: mockNonce.raw }]);
  });

  it('starts without a remembered account, and leaves none behind', async () => {
    google.signIn.mockResolvedValueOnce(googleAnswer());
    await signInWith('google', onName);
    const order = google.signIn.mock.invocationCallOrder[0] ?? 0;
    const forgets = google.signOut.mock.invocationCallOrder;
    expect(forgets).toHaveLength(2);
    expect(forgets[0]).toBeLessThan(order);
    expect(forgets[1]).toBeGreaterThan(order);
  });

  it('asks for a new token when somebody comes back on Android', async () => {
    onAndroid();
    // As Play Services do it: the same token until it is cleared, also after signing out.
    const issued = ['first', 'second'];
    const answer = async () => googleAnswer(issued[0]);
    google.signIn.mockImplementationOnce(answer).mockImplementationOnce(answer);
    google.clearCachedAccessToken.mockImplementationOnce(async (token) => {
      if (token === issued[0]) issued.shift();
      return null;
    });
    await signInWith('google', onName);
    await signInWith('google', onName);
    expect(bodies).toEqual(
      ['first', 'second'].map((id_token) => ({ provider: 'google', id_token })),
    );
  });

  it('signs in on Android also when the token cannot be cleared', async () => {
    onAndroid();
    google.signIn.mockResolvedValueOnce(googleAnswer());
    google.clearCachedAccessToken.mockRejectedValueOnce(new Error('maria@example.org'));
    await signInWith('google', onName);
    expect(bodies).toEqual([{ provider: 'google', id_token: 'google-id' }]);
  });

  it('does nothing when the member closes the window', async () => {
    await signInWith('google', onName);
    expect(onName).not.toHaveBeenCalled();
    expect(bodies).toEqual([]);
  });

  it.each([
    ['there is no token', () => google.signIn.mockResolvedValueOnce(googleAnswer(null))],
    ['Play Services are missing', () => google.hasPlayServices.mockRejectedValueOnce(new Error())],
    ['the SDK fails', () => google.signIn.mockRejectedValueOnce(new Error('maria@example.org'))],
    ['it is not configured', () => Object.assign(getEnv(), { googleWebClientId: undefined })],
    ['iOS has no client', () => Object.assign(getEnv(), { googleIosClientId: undefined })],
  ])('says that it is unavailable when %s', async (_why, arrange) => {
    arrange();
    const error: unknown = await signInWith('google', onName).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(SignInUnavailableError);
    expect(isProviderDown(error)).toBe(true);
    // The text of the SDK can name the account.
    expect(String(error)).not.toContain('maria');
    expect(bodies).toEqual([]);
  });
});

describe('Apple', () => {
  it('sends the nonce, the code and the token', async () => {
    apple.signInAsync.mockResolvedValueOnce(appleAnswer());
    await signInWith('apple', onName);
    expect(onName.mock.calls).toEqual([['Maria Silva']]);
    expect(apple.signInAsync).toHaveBeenCalledWith({
      requestedScopes: [0, 1],
      nonce: mockNonce.sha256,
    });
    expect(bodies).toEqual([
      {
        provider: 'apple',
        id_token: 'apple-id',
        authorization_code: 'apple-code',
        nonce: mockNonce.raw,
      },
    ]);
  });

  it('has no name after the first time', async () => {
    apple.signInAsync.mockResolvedValueOnce(appleAnswer({ fullName: null }));
    await signInWith('apple', onName);
    expect(onName.mock.calls).toEqual([[null]]);
  });

  it('does nothing when the member closes the window', async () => {
    apple.signInAsync.mockRejectedValueOnce({ code: 'ERR_REQUEST_CANCELED' });
    await signInWith('apple', onName);
    expect(onName).not.toHaveBeenCalled();
  });

  it.each([
    () => apple.signInAsync.mockRejectedValueOnce(new Error('unknown')),
    () => apple.signInAsync.mockResolvedValueOnce(appleAnswer({ authorizationCode: null })),
    () => apple.signInAsync.mockResolvedValueOnce(appleAnswer({ identityToken: null })),
  ])('says that it is unavailable when it fails (%#)', async (arrange) => {
    arrange();
    await expect(signInWith('apple', onName)).rejects.toBeInstanceOf(SignInUnavailableError);
  });

  it('is offered on iPhones only', async () => {
    await expect(isAppleAvailable()).resolves.toBe(true);
    apple.isAvailableAsync.mockRejectedValueOnce(new Error('native'));
    await expect(isAppleAvailable()).resolves.toBe(false);
    onAndroid();
    await expect(isAppleAvailable()).resolves.toBe(false);
  });
});

it('blames the connection when there is none', async () => {
  onlineManager.setOnline(false);
  google.signIn.mockRejectedValueOnce(new Error('network'));
  await expect(signInWith('google', onName)).rejects.toBeInstanceOf(NetworkError);
});

it('knows when our API cannot reach the provider', async () => {
  server.use(http.post(url('/api/v1/auth/sso'), () => problem(503, 'provider-unavailable')));
  google.signIn.mockResolvedValueOnce(googleAnswer());
  const error: unknown = await signInWith('google', onName).catch((reason: unknown) => reason);
  expect(isProviderDown(error)).toBe(true);
  await expect(getTokens()).resolves.toBeNull();
});
