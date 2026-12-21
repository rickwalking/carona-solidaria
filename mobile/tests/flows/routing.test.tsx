import { act, screen } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { renderRouter } from 'expo-router/testing-library';
import { http } from 'msw';
import { AppState, type AppStateStatus } from 'react-native';

import { apiFetch } from '@/api/client';
import { resetTokenMemory, saveTokens } from '@/lib/session/tokens';

import { setMockSession } from '../support/env';
import { meHandler, problem, server, url } from '../support/server';

const open = (initialUrl = '/') => renderRouter('./app', { initialUrl });
const heading = (name: string) => screen.findByRole('header', { name });

it.each([
  ['anonymous', 'Entrar'],
  ['needs_onboarding', 'Sobre você'],
  ['pending', 'Cadastro enviado'],
  ['rejected', 'Cadastro não aprovado'],
  ['suspended', 'Conta suspensa'],
  ['deletion_requested', 'Restaurar conta'],
  ['approved', 'Eventos'],
])('opens a mocked %s session on "%s"', async (status, title) => {
  setMockSession(status);
  await open();
  expect(await heading(title)).toBeOnTheScreen();
});

it.each(['/events', '/my-rides', '/inbox', '/profile', '/awaiting-approval', '/onboarding/about'])(
  'does not let an anonymous user open %s',
  async (path) => {
    await open(path);
    expect(await heading('Entrar')).toBeOnTheScreen();
  },
);

it('shows the four tabs to an approved member', async () => {
  setMockSession('approved');
  await open();
  await heading('Eventos');
  for (const tab of ['Eventos', 'Minhas caronas', 'Avisos', 'Perfil']) {
    expect(screen.getAllByText(tab).length).toBeGreaterThan(0);
  }
});

it('moves the user when any call answers 403 member-not-approved', async () => {
  await saveTokens({ access: 'a', refresh: 'r' });
  server.use(meHandler('approved'));
  await open();
  await heading('Eventos');

  server.use(
    meHandler('suspended'),
    http.get(url('/api/v1/events'), () => problem(403, 'member-not-approved')),
  );
  await act(async () => {
    await apiFetch('/api/v1/events').catch(() => undefined);
  });
  expect(await heading('Conta suspensa')).toBeOnTheScreen();
  expect(screen.queryByText('Minhas caronas')).toBeNull();
});

it('returns to sign-in with the reason when the session expires', async () => {
  await saveTokens({ access: 'a', refresh: 'r' });
  server.use(meHandler('approved'));
  await open();
  await heading('Eventos');

  server.use(
    http.get(url('/api/v1/events'), () => problem(401)),
    http.post(url('/api/v1/auth/refresh'), () => problem(401)),
  );
  await act(async () => {
    await apiFetch('/api/v1/events').catch(() => undefined);
  });
  expect(await heading('Entrar')).toBeOnTheScreen();
  expect(screen.getByRole('alert')).toHaveTextContent(/Sua sessão terminou/);
});

describe('returning to the foreground', () => {
  const listeners: ((state: AppStateStatus) => void)[] = [];
  const foreground = () => act(async () => listeners.forEach((listener) => listener('active')));

  beforeEach(async () => {
    listeners.length = 0;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
    });
    await saveTokens({ access: 'a', refresh: 'r' });
  });

  it('lands an approval', async () => {
    server.use(meHandler('pending'));
    await open();
    await heading('Cadastro enviado');
    server.use(meHandler('approved'));
    await foreground();
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('recovers a session the keychain could not give at start', async () => {
    resetTokenMemory();
    jest
      .mocked(SecureStore.getItemAsync)
      .mockRejectedValueOnce(new Error('locked'))
      .mockRejectedValueOnce(new Error('locked'));
    server.use(meHandler('approved'));
    await open();
    await heading('Entrar');
    await foreground();
    expect(await heading('Eventos')).toBeOnTheScreen();
  });
});

it('reaches the update screen from any state', async () => {
  await open('/update-required');
  expect(await heading('Precisamos de uma atualização')).toBeOnTheScreen();
});

it('explains an unknown link', async () => {
  await open('/nope');
  expect(await heading('Página não encontrada')).toBeOnTheScreen();
});
