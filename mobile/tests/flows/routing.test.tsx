import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { addBreadcrumb } from '@sentry/react-native';
import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import * as Firebase from '@react-native-firebase/analytics';
import { onlineManager } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import { renderRouter } from 'expo-router/testing-library';
import { http, HttpResponse } from 'msw';
import {
  AppState,
  Linking,
  StyleSheet,
  useColorScheme,
  type AppStateStatus,
  type ViewStyle,
} from 'react-native';

import { apiFetch } from '@/api/client';
import { signOut } from '@/lib/session/sign-out';
import { useSessionStore } from '@/lib/session/store';
import { resetTokenMemory, saveTokens } from '@/lib/session/tokens';

import tokens from '@/ui/tokens.json';

import { pretendBuild, setMockSession } from '../support/env';
import { configHandler, MEMBER_ID, meHandler, problem, server, url } from '../support/server';
import { loadUiFirst, nodesOf } from '../support/ui';

const open = (initialUrl = '/') => renderRouter('./app', { initialUrl });
loadUiFirst(async () => {
  setMockSession('approved');
  const view = await open('/gallery');
  await heading('Galeria');
  return view;
});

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

describe('what the shell keeps running', () => {
  const connection = (isConnected: boolean) =>
    act(async () => {
      for (const [listener] of jest.mocked(NetInfo.addEventListener).mock.calls)
        listener({ isConnected } as NetInfoState);
    });
  const TOO_OLD = { min_supported_version: { android: '9.0.0', ios: '9.0.0' } };

  it('reads the configuration again when it returns after an hour', async () => {
    const listeners: ((state: AppStateStatus) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
    });
    const foreground = () => act(async () => listeners.forEach((listener) => listener('active')));
    await open();
    await heading('Entrar');
    server.use(configHandler(TOO_OLD, '"2"'));
    await foreground();
    expect(await heading('Entrar')).toBeOnTheScreen();
    const later = Date.now() + 61 * 60_000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
    await foreground();
    clock.mockRestore();
    expect(await heading('Precisamos de uma atualização')).toBeOnTheScreen();
  });

  it('follows the connection, and catches up when it returns', async () => {
    await saveTokens({ access: 'a', refresh: 'r' });
    server.use(
      http.get(url('/api/v1/config'), () => HttpResponse.error()),
      http.get(url('/api/v1/me'), () => HttpResponse.error()),
    );
    await open();
    await heading('Entrar');
    await connection(false);
    expect(onlineManager.isOnline()).toBe(false);
    server.use(meHandler('approved'), configHandler());
    await connection(true);
    expect(onlineManager.isOnline()).toBe(true);
    expect(await heading('Eventos')).toBeOnTheScreen();
    expect(useSessionStore.getState().offline).toBe(false);

    await connection(false);
    await connection(true);
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('notices after an offline start that it is too old', async () => {
    server.use(http.get(url('/api/v1/config'), () => HttpResponse.error()));
    await open();
    await heading('Entrar');
    await connection(false);
    server.use(configHandler(TOO_OLD));
    await connection(true);
    expect(await heading('Precisamos de uma atualização')).toBeOnTheScreen();
  });

  it('measures with the consent of the member only, until they sign out', async () => {
    const listeners = new Set<(state: AppStateStatus) => void>();
    jest.mocked(AppState.addEventListener).mockImplementation((_type, listener) => {
      const added = listener as (state: AppStateStatus) => void;
      listeners.add(added);
      return { remove: () => listeners.delete(added) } as unknown as ReturnType<
        typeof AppState.addEventListener
      >;
    });
    const restore = pretendBuild('preview', false);
    const { setAnalyticsCollectionEnabled, logEvent } = jest.mocked(Firebase);
    await saveTokens({ access: 'a', refresh: 'r' });
    server.use(
      http.get(url('/api/v1/me'), () =>
        HttpResponse.json({
          id: MEMBER_ID,
          status: 'approved',
          consents: [{ kind: 'analytics', active: true }],
          is_test: false,
        }),
      ),
    );
    await open();
    await heading('Eventos');
    expect(setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith('analytics', true);
    await userEvent.press(screen.getByRole('tab', { name: 'Perfil' }));
    expect(logEvent).toHaveBeenLastCalledWith(
      'analytics',
      'screen_view',
      expect.objectContaining({ screen_name: '/(app)/(tabs)/profile' }),
    );
    // A withdrawal that the SDK did not take is tried again when the app returns.
    setAnalyticsCollectionEnabled.mockClear();
    setAnalyticsCollectionEnabled.mockRejectedValueOnce(new Error('native'));
    await act(() => signOut('user'));
    await heading('Entrar');
    expect(setAnalyticsCollectionEnabled).toHaveBeenCalledTimes(1);
    await act(async () => listeners.forEach((listener) => listener('active')));
    expect(setAnalyticsCollectionEnabled).toHaveBeenCalledTimes(2);
    expect(setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith('analytics', false);
    restore();
  });
});

describe('the look', () => {
  const headerColor = () => {
    const fields = nodesOf(screen.toJSON()).map(
      ({ props }) => StyleSheet.flatten(props.style as ViewStyle)?.backgroundColor,
    );
    // The page comes first, then the header.
    return fields.filter((color) => typeof color === 'string');
  };

  it('takes the colour of the church', async () => {
    server.use(configHandler({ accent_color: '#FFD9A0' }));
    await open();
    await heading('Entrar');
    await waitFor(() => expect(headerColor()).toContain('#FFD9A0'));
  });

  it('follows the colour scheme of the phone', async () => {
    await open();
    await heading('Entrar');
    expect(headerColor()).toContain(tokens.color.light.page.value);
    await screen.unmount();
    jest.mocked(useColorScheme).mockReturnValue('dark');
    await open();
    await heading('Entrar');
    expect(headerColor()).toContain(tokens.color.dark.page.value);
    expect(headerColor()).not.toContain(tokens.color.light.page.value);
    jest.mocked(useColorScheme).mockReturnValue('light');
  });
});

describe('an app that is too old', () => {
  it.each(['/', '/events', '/sign-in', '/gallery', '/nope'])(
    'shows only the update screen for %s',
    async (path) => {
      setMockSession('approved');
      server.use(configHandler({ min_supported_version: { android: '1.4.0', ios: '1.4.0' } }));
      await open(path);
      expect(await heading('Precisamos de uma atualização')).toBeOnTheScreen();
      expect(screen.queryByRole('tab')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Voltar' })).toBeNull();

      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue();
      await userEvent.press(screen.getByRole('button', { name: 'Atualizar agora' }));
      expect(openURL).toHaveBeenCalledWith('https://example.org/i');
    },
  );

  it('has no button until the app is in the store', async () => {
    server.use(
      configHandler({
        min_supported_version: { android: '1.4.0', ios: '1.4.0' },
        store_urls: { android: null, ios: null },
      }),
    );
    await open();
    await heading('Precisamos de uma atualização');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

it('goes on with the default colour when the one of the church cannot be used', async () => {
  server.use(configHandler({ accent_color: 'blue' }));
  await open();
  await heading('Entrar');
  expect(addBreadcrumb).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'config-accent-rejected' }),
  );
});

describe('the development gallery', () => {
  let restore = () => undefined as void;
  afterEach(() => restore());

  it('opens in a development build', async () => {
    await open('/gallery');
    expect(await heading('Galeria')).toBeOnTheScreen();
  });

  it.each([
    ['production', false],
    ['preview', false],
    // A release bundle of the development variant, and a development bundle of another one.
    ['development', false],
    ['preview', true],
  ] as const)('is not reachable in a %s build (dev bundle: %s)', async (variant, dev) => {
    restore = pretendBuild(variant, dev);
    await open('/gallery');
    expect(await heading('Entrar')).toBeOnTheScreen();
    expect(screen.queryByText('Galeria')).toBeNull();
  });
});

it('moves between the tabs, and opens the licences without the tab bar', async () => {
  setMockSession('approved');
  await open();
  await heading('Eventos');
  await userEvent.press(screen.getByRole('tab', { name: 'Perfil' }));
  expect(await heading('Perfil')).toBeOnTheScreen();
  expect(screen.getByRole('tab', { name: 'Perfil' })).toBeSelected();
  await userEvent.press(screen.getByRole('button', { name: 'Licenças' }));
  expect(await heading('Piazzolla')).toBeOnTheScreen();
  await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
  expect(await heading('Perfil')).toBeOnTheScreen();
});

it('goes back to the profile from licences that a link opened', async () => {
  setMockSession('approved');
  await open('/settings/licenses');
  await heading('Piazzolla');
  await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
  expect(await heading('Perfil')).toBeOnTheScreen();
});

it('explains an unknown link', async () => {
  await open('/nope');
  expect(await heading('Página não encontrada')).toBeOnTheScreen();
});
