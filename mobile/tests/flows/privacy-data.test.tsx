import * as Sentry from '@sentry/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Firebase from '@react-native-firebase/analytics';
import { onlineManager } from '@tanstack/react-query';
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';
import * as Sharing from 'expo-sharing';
import * as WebBrowser from 'expo-web-browser';
import { http, HttpResponse } from 'msw';

import { queryClient } from '@/lib/query/client';
import { useSessionStore } from '@/lib/session/store';

import { pretendBuild } from '../support/env';
import { files } from '../support/files';
import { consents, meHandler, problem, server, unauthorized, url } from '../support/server';
import { signedInAs } from '../support/session';
import { readStep, settle } from '../support/time';
import { loadUiFirst } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

const REQUIRED = ['terms', 'privacy', 'location', 'church_membership'];
const DATES = { accepted_at: '2026-03-10T15:00:00Z', revoked_at: null };
const WITHDRAWN = { ...DATES, revoked_at: '2026-12-22T15:00:00Z' };
const CONSENT = url('/api/v1/me/consents/:kind');

const user = userEvent.setup();
const heading = (name: string) => screen.findByRole('header', { name });
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => user.press(button(name));
const toggle = () => screen.getByRole('checkbox', { name: /^Ajudar a melhorar o app/ });

/** What the API knows, and every change it was asked for. */
let active: string[] = [];
const withdrawn: string[] = [];
let version = '1';
const asked: string[] = [];
const me = (status = 'approved', changes: object = {}) =>
  meHandler(status, undefined, {
    consents: consents(active, version).map((consent) => ({
      ...consent,
      ...(consent.active && DATES),
      ...(withdrawn.includes(consent.kind) && !consent.active && WITHDRAWN),
    })),
    ...changes,
  });

async function open(): Promise<void> {
  await signedInAs('approved');
  server.use(me());
  await renderRouter('./app', { initialUrl: '/settings/privacy-data' });
  await heading('Seus consentimentos');
}

beforeEach(() => {
  active = [...REQUIRED];
  version = '1';
  asked.length = 0;
  withdrawn.length = 0;
  server.use(
    http.put(CONSENT, async ({ params, request }) => {
      const body = (await request.json()) as { version: string };
      const kind = String(params.kind);
      asked.push(`PUT ${kind} ${body.version}`);
      if (body.version !== version) return problem(422, 'consent-version-outdated');
      active.push(kind);
      server.use(me());
      return HttpResponse.json(consents(active, version).find((consent) => consent.kind === kind));
    }),
    http.delete(CONSENT, ({ params }) => {
      const kind = String(params.kind);
      asked.push(`DELETE ${kind}`);
      active = active.filter((other) => other !== kind);
      withdrawn.push(kind);
      server.use(
        kind === 'church_membership'
          ? me('suspended', { suspension_reason: 'consent_withdrawn' })
          : me(),
      );
      return new HttpResponse(null, { status: 204 });
    }),
  );
});

describe('the consents', () => {
  it('have their dates, and only two can be withdrawn here', async () => {
    await open();
    expect(screen.getAllByText('Aceito em 10 de mar. de 2026')).toHaveLength(4);
    const labels = screen.getAllByText('Retirar');
    expect(labels).toHaveLength(2);
    expect(button('Retirar: Localização aproximada')).toBeOnTheScreen();
    expect(button('Retirar: Participação na igreja')).toBeOnTheScreen();
    expect(screen.getByText(/^Contatos que você já compartilhou/)).toBeOnTheScreen();
  });

  it('link to the public texts', async () => {
    await open();
    await press('Política de privacidade');
    await press('Termos de uso');
    expect(jest.mocked(WebBrowser.openBrowserAsync).mock.calls).toEqual([
      [url('/privacy')],
      [url('/terms')],
    ]);
  });

  it('about the location: the consequence, then out, then given again', async () => {
    await open();
    queryClient.setQueryData(['/api/v1/me/location'], { area_point: { lat: 1, lng: 2 } });
    await press('Retirar: Localização aproximada');
    expect(screen.getByRole('alert')).toHaveTextContent(/você não pode usar o app até aceitar/);
    expect(asked).toEqual([]);
    await press('Cancelar');
    expect(screen.queryByRole('alert')).toBeNull();

    await press('Retirar: Localização aproximada');
    await readStep();
    await press('Retirar consentimento');
    expect(await screen.findByText('Retirado em 22 de dez. de 2026')).toBeOnTheScreen();
    expect(asked).toEqual(['DELETE location']);
    expect(screen.getByText('Você não pode usar o app até aceitar de novo.')).toBeOnTheScreen();
    expect(queryClient.getQueryData(['/api/v1/me/location'])).toBeUndefined();
    expect(useSessionStore.getState().status).toBe('approved');

    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await press('Dar consentimento de novo');
    await waitFor(() => expect(asked).toEqual(['DELETE location', 'PUT location 1']));
    expect(
      await screen.findByRole('button', { name: 'Retirar: Localização aproximada' }),
    ).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledWith('Aceito em 10 de mar. de 2026');
    announce.mockRestore();
  });

  it('show a withdrawal that was done although its answer was lost', async () => {
    await open();
    server.use(
      http.delete(CONSENT, () => {
        active = active.filter((kind) => kind !== 'location');
        withdrawn.push('location');
        server.use(me());
        return HttpResponse.error();
      }),
    );
    await press('Retirar: Localização aproximada');
    await readStep();
    await press('Retirar consentimento');
    expect(await screen.findByText('Retirado em 22 de dez. de 2026')).toBeOnTheScreen();
    expect(button('Dar consentimento de novo')).toBeOnTheScreen();
  });

  it('about the church: a double tap does not confirm the second step', async () => {
    await open();
    await press('Retirar: Participação na igreja');
    await press('Continuar');
    await press('Retirar e desativar minha conta');
    await settle();
    expect(asked).toEqual([]);
  });

  it('about the church: two steps, then the account is suspended', async () => {
    await open();
    await press('Retirar: Participação na igreja');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Sua conta será desativada e suas caronas serão canceladas.',
    );
    await press('Continuar');
    expect(asked).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent(/^Tem certeza\?/);
    await press('Cancelar');
    expect(screen.queryByRole('alert')).toBeNull();

    await press('Retirar: Participação na igreja');
    await press('Continuar');
    await readStep();
    await press('Retirar e desativar minha conta');
    expect(await heading('Conta suspensa')).toBeOnTheScreen();
    expect(screen.getByText(/porque você retirou o consentimento/)).toBeOnTheScreen();
    expect(asked).toEqual(['DELETE church_membership']);
  });

  it('about the church: goes on when the new status could not be read at first', async () => {
    await open();
    await press('Retirar: Participação na igreja');
    await press('Continuar');
    server.use(
      http.get(url('/api/v1/me'), () => HttpResponse.error()),
      http.delete(CONSENT, () => new HttpResponse(null, { status: 204 })),
    );
    await readStep();
    await press('Retirar e desativar minha conta');
    expect(await screen.findByText(/^Sem conexão com a internet/)).toBeOnTheScreen();
    server.use(me('suspended', { suspension_reason: 'consent_withdrawn' }));
    await readStep();
    await press('Retirar e desativar minha conta');
    expect(await heading('Conta suspensa')).toBeOnTheScreen();
  });

  it('say when it did not work, and change nothing', async () => {
    server.use(http.delete(CONSENT, () => problem(500)));
    await open();
    await press('Retirar: Localização aproximada');
    await readStep();
    await press('Retirar consentimento');
    expect(await screen.findByText(/^Algo deu errado do nosso lado/)).toBeOnTheScreen();
    expect(button('Retirar consentimento')).toBeEnabled();
  });

  it('are never given for a text that the member did not see', async () => {
    active = REQUIRED.filter((kind) => kind !== 'location');
    await open();
    expect(screen.getByText('Ainda não aceito')).toBeOnTheScreen();
    version = '2';
    server.use(me());
    await press('Dar consentimento de novo');
    expect(
      await screen.findByText('Os textos mudaram. Leia de novo antes de aceitar.'),
    ).toBeOnTheScreen();
    expect(active).not.toContain('location');
    await press('Dar consentimento de novo');
    await waitFor(() => expect(asked).toEqual(['PUT location 1', 'PUT location 2']));
  });

  it('cannot be changed without a connection', async () => {
    await open();
    await act(async () => onlineManager.setOnline(false));
    expect(screen.queryByText('Retirar')).toBeNull();
    expect(screen.queryByText('Baixar meus dados')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Desligado')).toBeOnTheScreen();
    expect(screen.getByText(/^Sem conexão\. Mostrando informações/)).toBeOnTheScreen();
  });
});

describe('the usage data', () => {
  let restore = () => undefined as void;
  beforeEach(() => {
    restore = pretendBuild('production', false);
  });
  afterEach(() => restore());

  it('is off, and turning it on records the consent with the text that was read', async () => {
    await open();
    expect(toggle()).not.toBeChecked();
    await user.press(toggle());
    await waitFor(() => expect(asked).toEqual(['PUT analytics 1']));
    await waitFor(() => expect(toggle()).toBeChecked());
    // The API does not say yet who is a test member, so nobody is measured.
    expect(useSessionStore.getState().analyticsAllowed).toBe(false);
    expect(Firebase.setAnalyticsCollectionEnabled).not.toHaveBeenCalledWith('analytics', true);
  });

  it('is measured only after the consent, and stops and is erased on withdrawal', async () => {
    const known = (changes: object) => me('approved', { is_test: false, ...changes });
    await open();
    server.use(
      http.put(CONSENT, () => {
        expect(Firebase.setAnalyticsCollectionEnabled).not.toHaveBeenCalledWith('analytics', true);
        active.push('analytics');
        server.use(known({}));
        return HttpResponse.json(consents(active)[4]);
      }),
    );
    await user.press(toggle());
    await waitFor(() =>
      expect(Firebase.setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith('analytics', true),
    );
    expect(await screen.findByText(/^Ao desligar, o envio para/)).toBeOnTheScreen();

    jest.mocked(Firebase.resetAnalyticsData).mockClear();
    await user.press(toggle());
    await waitFor(() => expect(asked).toEqual(['DELETE analytics']));
    await waitFor(() => expect(toggle()).not.toBeChecked());
    expect(Firebase.setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith('analytics', false);
    expect(Firebase.resetAnalyticsData).toHaveBeenCalledTimes(1);
  });

  it('stops on this phone even when the API cannot be told, and says so', async () => {
    active.push('analytics');
    await open();
    await act(async () => useSessionStore.setState({ analyticsAllowed: true }));
    server.use(http.delete(CONSENT, () => problem(500)));
    await user.press(toggle());
    expect(await screen.findByText(/^Algo deu errado do nosso lado/)).toBeOnTheScreen();
    expect(toggle()).toBeChecked();
    expect(Firebase.setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith('analytics', false);
    expect(useSessionStore.getState().analyticsAllowed).toBe(false);
  });
});

describe('the export', () => {
  const EXPORT = { profile: { name: 'Maria Silva', phone: '+5511987654321' }, other: {} };
  const share = jest.mocked(Sharing.shareAsync);
  const exports = (answer: () => Response | Promise<Response> = () => HttpResponse.json(EXPORT)) =>
    server.use(http.get(url('/api/v1/me/export'), answer));

  it('opens the share sheet with the file, and leaves nothing behind', async () => {
    exports();
    let shared = '';
    share.mockImplementationOnce(async (uri) => {
      expect(uri).toMatch(/\/meus-dados-\d{4}-\d{2}-\d{2}\.json$/);
      shared = files.get(uri) ?? '';
    });
    await open();
    expect(screen.getByText(/^O arquivo tem seus dados pessoais/)).toBeOnTheScreen();
    await press('Baixar meus dados');
    await waitFor(() => expect(JSON.parse(shared)).toEqual(EXPORT));
    expect(await screen.findByRole('button', { name: 'Baixar meus dados' })).toBeOnTheScreen();
    expect(files.size).toBe(0);

    const stored = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
    const kept = [
      queryClient
        .getQueryCache()
        .getAll()
        .map(({ queryKey, state }) => [queryKey, state]),
      queryClient
        .getMutationCache()
        .getAll()
        .map(({ state }) => state),
      stored,
      jest.mocked(Sentry.addBreadcrumb).mock.calls,
      jest.mocked(Sentry.captureMessage).mock.calls,
    ];
    expect(JSON.stringify(kept)).not.toMatch(/Maria|98765|export/);
  });

  it('is asked for once, however often the member taps', async () => {
    let answer: () => void = () => undefined;
    const asks = jest.fn(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      return HttpResponse.json(EXPORT);
    });
    exports(asks);
    await open();
    await press('Baixar meus dados');
    await waitFor(() => expect(asks).toHaveBeenCalled());
    await press('Preparando o arquivo');
    await act(async () => answer());
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(asks).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the API fails', () => exports(() => problem(500)), /^Algo deu errado do nosso lado/],
    ['there is no answer', () => exports(() => HttpResponse.error()), /^Sem conexão com a/],
    [
      'the phone cannot share',
      () => {
        exports();
        share.mockRejectedValueOnce(new Error('/cache/meus-dados.json'));
      },
      /^Não conseguimos compartilhar o arquivo/,
    ],
  ])('says so when %s', async (_when, arrange, text) => {
    arrange();
    await open();
    await press('Baixar meus dados');
    expect(await screen.findByText(text)).toBeOnTheScreen();
    expect(files.size).toBe(0);
    expect(button('Baixar meus dados')).toBeEnabled();
  });

  it('does not open for whoever is there when the answer comes late', async () => {
    let answer: () => void = () => undefined;
    const asks = jest.fn(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      return HttpResponse.json(EXPORT);
    });
    exports(asks);
    await open();
    await press('Baixar meus dados');
    await waitFor(() => expect(asks).toHaveBeenCalled());
    await press('Voltar');
    await heading('Perfil');
    await act(async () => answer());
    await settle();
    expect(share).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it('ends with the session', async () => {
    exports(unauthorized);
    server.use(http.post(url('/api/v1/auth/refresh'), unauthorized));
    await open();
    await press('Baixar meus dados');
    expect(await heading('Carona Solidária')).toBeOnTheScreen();
    expect(share).not.toHaveBeenCalled();
  });
});
