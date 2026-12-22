import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { screen, userEvent } from '@testing-library/react-native';
import * as Apple from 'expo-apple-authentication';
import { renderRouter } from 'expo-router/testing-library';
import * as WebBrowser from 'expo-web-browser';
import { http } from 'msw';

import { getEnv } from '@/lib/config/env';

import { problem, server, url } from '../support/server';
import { loadUiFirst } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

const mockNonce = { raw: 'r'.repeat(32), sha256: 'h'.repeat(64) };
jest.mock('@/lib/sign-in/nonce', () => ({ createNonce: jest.fn(async () => mockNonce) }));

const user = userEvent.setup();
const heading = (name: string) => screen.findByRole('header', { name });
const google = () => screen.getByRole('button', { name: 'Entrar com Google' });
const apple = () => screen.findByRole('button', { name: 'Entrar com Apple' });

const GOOGLE_ANSWER = {
  type: 'success',
  data: { idToken: 'google-id', user: { name: 'Maria' }, scopes: [], serverAuthCode: null },
} as unknown as Awaited<ReturnType<typeof GoogleSignin.signIn>>;

beforeEach(async () => {
  Object.assign(getEnv(), { googleWebClientId: 'web-client', googleIosClientId: 'ios-client' });
  await renderRouter('./app', { initialUrl: '/' });
  await heading('Carona Solidária');
});
afterEach(() => {
  Object.assign(getEnv(), { googleWebClientId: undefined, googleIosClientId: undefined });
});

it('says nothing when the member closes the window of the provider', async () => {
  await user.press(google());
  jest.mocked(Apple.signInAsync).mockRejectedValueOnce({ code: 'ERR_REQUEST_CANCELED' });
  await user.press(await apple());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(google()).toBeEnabled();
});

it('takes one sign-in at a time', async () => {
  let answer: (value: typeof GOOGLE_ANSWER) => void = () => undefined;
  jest.mocked(GoogleSignin.signIn).mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await user.press(google());
  expect(google()).toBeDisabled();
  await user.press(await apple());
  expect(Apple.signInAsync).not.toHaveBeenCalled();
  server.use(http.post(url('/api/v1/auth/sso'), () => problem(500)));
  answer(GOOGLE_ANSWER);
  expect(await screen.findByText(/^Algo deu errado do nosso lado/)).toBeOnTheScreen();
  expect(google()).toBeEnabled();
});

it('says that signing in is unavailable, and forgets it at the next try', async () => {
  server.use(http.post(url('/api/v1/auth/sso'), () => problem(503, 'provider-unavailable')));
  jest.mocked(GoogleSignin.signIn).mockResolvedValueOnce(GOOGLE_ANSWER);
  await user.press(google());
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'O login está indisponível agora. Tente de novo em alguns minutos.',
  );
  await user.press(google());
  expect(screen.queryByRole('alert')).toBeNull();
});

it('opens the public texts', async () => {
  await user.press(screen.getByRole('link', { name: 'Privacidade' }));
  await user.press(screen.getByRole('link', { name: 'Termos' }));
  expect(jest.mocked(WebBrowser.openBrowserAsync).mock.calls).toEqual([
    [url('/privacy')],
    [url('/terms')],
  ]);
});
