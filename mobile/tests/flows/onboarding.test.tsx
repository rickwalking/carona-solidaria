import * as Sentry from '@sentry/react-native';
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import * as Firebase from '@react-native-firebase/analytics';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Apple from 'expo-apple-authentication';
import { router } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import * as WebBrowser from 'expo-web-browser';
import { http, HttpResponse } from 'msw';
import { AppState, TextInput, type AppStateStatus } from 'react-native';

import type { OnboardingCreate } from '@/api/generated/model';
import { useOnboardingDraft } from '@/features/auth/onboarding-draft';
import { queryClient } from '@/lib/query/client';
import type * as MemberCache from '@/lib/session/member-cache';

import { pretendBuild } from '../support/env';
import { consents, meHandler, memberBody, problem, server, url } from '../support/server';
import { signedInAs } from '../support/session';
import { loadUiFirst } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

const mockNonce = { raw: 'r'.repeat(32), sha256: 'h'.repeat(64) };
jest.mock('@/lib/sign-in/nonce', () => ({ createNonce: jest.fn(async () => mockNonce) }));

// A phone needs a moment to write; in memory it takes none, which hides what depends on it.
jest.mock('@/lib/session/member-cache', () => {
  const real = jest.requireActual<typeof MemberCache>('@/lib/session/member-cache');
  // Not the global timers, which the router's test library replaces.
  const { setImmediate: nextTurn } =
    jest.requireActual<typeof import('node:timers/promises')>('node:timers/promises');
  const writeCachedMember: typeof real.writeCachedMember = async (member) => {
    for (let turn = 0; turn < 5; turn++) await nextTurn();
    await real.writeCachedMember(member);
  };
  return { ...real, writeCachedMember };
});

const REQUIRED = [
  'Termos de uso',
  'Política de privacidade',
  'Localização aproximada',
  'Participação na igreja',
];
const ANALYTICS = 'Ajudar a melhorar o app';
const PERSONAL =
  /Maria|98765|1970-07-03|maria\.silva|access-1|refresh-1|apple-id|apple-code|rrrrrrrr/;

const user = userEvent.setup();
const open = (initialUrl = '/') => renderRouter('./app', { initialUrl });
const heading = (name: string) => screen.findByRole('header', { name });
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => user.press(button(name));
const field = (name: string) => screen.getByLabelText(name);
/** Labels of the fields that a form focused. The form library asks twice. */
const focused = () => {
  const { contexts } = jest.mocked(TextInput.prototype.focus).mock;
  const inputs = contexts as unknown as { props: { accessibilityLabel: string } }[];
  return [...new Set(inputs.map(({ props }) => props.accessibilityLabel))];
};
const checkbox = (title: string) => screen.getByRole('checkbox', { name: new RegExp(`^${title}`) });

const listeners: ((state: AppStateStatus) => void)[] = [];
const foreground = () => act(async () => listeners.forEach((listener) => listener('active')));

const sent: OnboardingCreate[] = [];
const granted: string[] = [];

/** The API after onboarding: a pending member, whose consents are the ones that were sent. */
function acceptRegistration(): void {
  server.use(
    http.post(url('/api/v1/auth/onboarding'), async ({ request }) => {
      const body = (await request.json()) as OnboardingCreate;
      sent.push(body);
      const active = body.consents.map(({ kind }) => kind);
      server.use(meHandler('pending', undefined, { consents: consents(active) }));
      return HttpResponse.json(memberBody({ status: 'pending' }));
    }),
  );
}

const refuseRegistration = (type: string, errors?: object[], status = 422) =>
  server.use(
    http.post(url('/api/v1/auth/onboarding'), async ({ request }) => {
      sent.push((await request.json()) as OnboardingCreate);
      return HttpResponse.json(
        { type, title: 'x', status, errors },
        { status, headers: { 'Content-Type': 'application/problem+json' } },
      );
    }),
  );

async function fillAbout({ year = '1970' } = {}): Promise<void> {
  await user.clear(field('Nome completo'));
  await user.type(field('Nome completo'), 'Maria Silva');
  await user.type(field('Celular com DDD'), '11987654321');
  await user.type(field('Data de nascimento, Dia'), '3');
  await user.type(field('Data de nascimento, Mês'), '7');
  await user.type(field('Data de nascimento, Ano'), year);
}

async function reachReview({ analytics = false } = {}): Promise<void> {
  await heading('Sobre você');
  await fillAbout();
  await press('Continuar');
  await heading('Sua privacidade');
  for (const title of REQUIRED) await user.press(checkbox(title));
  if (analytics) await user.press(checkbox(ANALYTICS));
  await press('Continuar');
  await heading('Quase lá');
}

beforeEach(() => {
  sent.length = 0;
  granted.length = 0;
  listeners.length = 0;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.push(listener as (state: AppStateStatus) => void);
    return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
  });
  server.use(
    http.put(url('/api/v1/me/consents/:kind'), ({ params }) => {
      granted.push(`${String(params.kind)} after ${sent.length}`);
      return HttpResponse.json(consents(['analytics'])[4]);
    }),
  );
});
afterEach(() => jest.restoreAllMocks());

it('goes from sign-in through onboarding and approval to the events, and tells nobody else', async () => {
  const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    jest.spyOn(console, level).mockImplementation(() => undefined),
  );
  jest.mocked(Apple.signInAsync).mockResolvedValueOnce({
    identityToken: 'apple-id',
    authorizationCode: 'apple-code',
    fullName: { givenName: 'Maria', familyName: null },
  } as unknown as Apple.AppleAuthenticationCredential);
  server.use(
    meHandler('pending', ['access-1'], { needs_onboarding: true }),
    http.post(url('/api/v1/auth/sso'), () =>
      HttpResponse.json({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_in: 900,
        needs_onboarding: true,
      }),
    ),
  );
  acceptRegistration();

  await open();
  await heading('Carona Solidária');
  await user.press(await screen.findByRole('button', { name: 'Entrar com Apple' }));
  await heading('Sobre você');
  expect(screen.getByText('Etapa 1 de 3')).toBeOnTheScreen();
  expect(field('Nome completo')).toHaveDisplayValue('Maria');
  await reachReview();
  expect(screen.getByText('Etapa 3 de 3')).toBeOnTheScreen();
  expect(screen.getByLabelText('Nome completo, Maria Silva')).toBeOnTheScreen();
  expect(screen.getByLabelText('Celular com DDD, (11) 98765-4321')).toBeOnTheScreen();

  const stored = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
  expect(JSON.stringify(stored)).not.toMatch(PERSONAL);

  await press('Enviar cadastro');
  await heading('Cadastro enviado');
  expect(sent).toEqual([
    {
      name: 'Maria Silva',
      phone: '+5511987654321',
      birth_date: '1970-07-03',
      consents: ['terms', 'privacy', 'location', 'church_membership'].map((kind) => ({
        kind,
        version: '1',
      })),
    },
  ]);
  expect(granted).toEqual([]);
  // Nothing typed is kept, not even in memory.
  expect(useOnboardingDraft.getState().about.name).toBe('');
  expect(JSON.stringify(queryClient.getMutationCache().getAll())).not.toMatch(PERSONAL);

  server.use(meHandler('approved'));
  await foreground();
  expect(await heading('Eventos')).toBeOnTheScreen();

  const reported = [Sentry.addBreadcrumb, Sentry.captureMessage].flatMap(
    (report) => jest.mocked(report).mock.calls as unknown[],
  );
  const written = logged.flatMap((spy) => spy.mock.calls as unknown[]);
  expect(JSON.stringify([reported, written])).not.toMatch(PERSONAL);
});

describe('step 1', () => {
  beforeEach(() => signedInAs('needs_onboarding'));

  it('shows what is missing next to each field, and focuses the first', async () => {
    await open();
    await heading('Sobre você');
    await press('Continuar');
    const alerts = (await screen.findAllByRole('alert')).map((alert) => alert.props.children);
    expect(alerts).toEqual([
      'Confira os campos com aviso para continuar.',
      'Escreva seu nome completo.',
      'Escreva o celular com DDD. Exemplo: (11) 98765-4321.',
      'Escreva o dia, o mês e o ano com quatro números.',
    ]);
    expect(focused()).toEqual(['Nome completo']);
    expect(field('Data de nascimento, Dia').props.accessibilityHint).toMatch(/^Escreva o dia/);
    expect(await heading('Sobre você')).toBeOnTheScreen();
  });

  it('checks a field when it is left', async () => {
    await open();
    await heading('Sobre você');
    await user.type(field('Celular com DDD'), '1133334444');
    expect(await screen.findByText(/^Escreva o celular com DDD/)).toBeOnTheScreen();
    expect(screen.queryByText('Escreva seu nome completo.')).toBeNull();
  });

  it('sends a minor to the end of the road, and keeps nothing', async () => {
    await open();
    await heading('Sobre você');
    await fillAbout({ year: String(new Date().getFullYear() - 10) });
    await press('Continuar');
    await heading('Menores de 18 anos');
    expect(useOnboardingDraft.getState()).toMatchObject({
      about: { name: '', phone: '', day: '', month: '', year: '' },
      accepted: {},
    });
    expect(sent).toEqual([]);

    server.use(
      http.post(url('/api/v1/auth/logout'), () => new HttpResponse(null, { status: 204 })),
    );
    await press('Sair');
    expect(await heading('Carona Solidária')).toBeOnTheScreen();
    expect(useOnboardingDraft.getState().underAge).toBe(false);
  });
});

describe('step 2', () => {
  beforeEach(() => signedInAs('needs_onboarding'));

  const reachPrivacy = async () => {
    await open();
    await heading('Sobre você');
    await fillAbout();
    await press('Continuar');
    await heading('Sua privacidade');
  };

  it('needs the four consents, one by one, and never the optional one', async () => {
    await reachPrivacy();
    const reason = 'Marque os quatro itens para continuar.';
    for (const title of [...REQUIRED, ANALYTICS]) expect(checkbox(title)).not.toBeChecked();
    await user.press(checkbox(ANALYTICS));
    for (const title of REQUIRED) {
      expect(button('Continuar')).toBeDisabled();
      expect(screen.getByText(reason)).toBeOnTheScreen();
      await user.press(checkbox(title));
    }
    expect(button('Continuar')).toBeEnabled();
    expect(screen.queryByText(reason)).toBeNull();
    await user.press(checkbox(ANALYTICS));
    expect(button('Continuar')).toBeEnabled();
    await user.press(checkbox('Participação na igreja'));
    expect(button('Continuar')).toBeDisabled();
  });

  it('names the church, puts its consent under its own heading, and opens the texts', async () => {
    await reachPrivacy();
    expect(screen.getByRole('header', { name: 'Sua igreja' })).toBeOnTheScreen();
    expect(screen.getByText(/você informa que participa da Igreja Exemplo/)).toBeOnTheScreen();
    await user.press(screen.getByRole('link', { name: 'Ler completo: Termos de uso' }));
    await user.press(screen.getByRole('link', { name: 'Saiba mais' }));
    expect(jest.mocked(WebBrowser.openBrowserAsync).mock.calls).toEqual([
      [url('/terms')],
      [url('/privacy')],
    ]);
  });

  it('keeps what was typed when going back', async () => {
    await reachPrivacy();
    await user.press(checkbox('Termos de uso'));
    await press('Voltar');
    await heading('Sobre você');
    expect(field('Celular com DDD')).toHaveDisplayValue('(11) 98765-4321');
    await press('Continuar');
    await heading('Sua privacidade');
    expect(checkbox('Termos de uso')).toBeChecked();
  });
});

it.each(['/onboarding/privacy', '/onboarding/review'])(
  'starts at step 1 when %s is opened with nothing typed',
  async (path) => {
    await signedInAs('needs_onboarding');
    await open(path);
    expect(await heading('Sobre você')).toBeOnTheScreen();
  },
);

describe('step 3', () => {
  beforeEach(() => signedInAs('needs_onboarding'));

  it('records the optional consent before anything is measured', async () => {
    const restore = pretendBuild('preview', false);
    acceptRegistration();
    server.use(
      http.put(url('/api/v1/me/consents/analytics'), async ({ request }) => {
        expect(await request.json()).toEqual({ version: '1' });
        expect(Firebase.setAnalyticsCollectionEnabled).not.toHaveBeenCalledWith('analytics', true);
        granted.push(`analytics after ${sent.length}`);
        server.use(
          meHandler('pending', undefined, { consents: consents(['analytics']), is_test: false }),
        );
        return HttpResponse.json(consents(['analytics'])[4]);
      }),
    );
    await open();
    await reachReview({ analytics: true });
    await press('Enviar cadastro');
    await heading('Cadastro enviado');
    expect(granted).toEqual(['analytics after 1']);
    await waitFor(() => expect(Firebase.logEvent).toHaveBeenCalled());
    expect(sent[0]?.consents.map(({ kind }) => kind)).not.toContain('analytics');
    expect(Firebase.setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith('analytics', true);
    expect(jest.mocked(Firebase.logEvent).mock.calls[0]?.[1]).toBe('onboarding_submitted');
    restore();
  });

  it('registers even if the optional consent cannot be recorded', async () => {
    acceptRegistration();
    server.use(http.put(url('/api/v1/me/consents/analytics'), () => problem(500)));
    await open();
    await reachReview({ analytics: true });
    await press('Enviar cadastro');
    expect(await heading('Cadastro enviado')).toBeOnTheScreen();
  });

  it('takes a field the API refused back to step 1', async () => {
    refuseRegistration('validation-error', [{ location: ['body', 'phone'], code: 'x' }]);
    await open();
    await reachReview();
    await press('Enviar cadastro');
    await heading('Sobre você');
    expect(await screen.findByText(/^Escreva o celular com DDD/)).toBeOnTheScreen();
    expect(field('Nome completo')).toHaveDisplayValue('Maria Silva');
    expect(focused()).toEqual(['Celular com DDD']);
    // Corrected, and sent again.
    acceptRegistration();
    await user.clear(field('Celular com DDD'));
    await user.type(field('Celular com DDD'), '11987651234');
    await press('Continuar');
    await heading('Sua privacidade');
    await press('Continuar');
    await heading('Quase lá');
    await press('Enviar cadastro');
    await heading('Cadastro enviado');
    expect(sent.map(({ phone }) => phone)).toEqual(['+5511987654321', '+5511987651234']);
  });

  it('sends a minor by the clock of the API to the same place', async () => {
    refuseRegistration('age-below-minimum');
    await open();
    await reachReview();
    await press('Enviar cadastro');
    await heading('Menores de 18 anos');
    expect(useOnboardingDraft.getState().about.name).toBe('');
    // The form that held the data is closed too, not just covered.
    expect(router.canGoBack()).toBe(false);
    expect(JSON.stringify(queryClient.getMutationCache().getAll())).not.toMatch(PERSONAL);
  });

  it('asks again when the texts changed meanwhile', async () => {
    refuseRegistration('consent-version-outdated');
    await open();
    await reachReview();
    server.use(
      meHandler('pending', undefined, { needs_onboarding: true, consents: consents([], '2') }),
    );
    await press('Enviar cadastro');
    await heading('Sua privacidade');
    expect(await screen.findByText(/^Os textos mudaram/)).toBeOnTheScreen();
    for (const title of REQUIRED) expect(checkbox(title)).not.toBeChecked();
    acceptRegistration();
    for (const title of REQUIRED) await user.press(checkbox(title));
    await press('Continuar');
    await heading('Quase lá');
    await press('Enviar cadastro');
    await heading('Cadastro enviado');
    expect(sent.at(-1)?.consents.every(({ version }) => version === '2')).toBe(true);
  });

  it('keeps everything when there is no answer, and finds a registration that got through', async () => {
    server.use(http.post(url('/api/v1/auth/onboarding'), () => HttpResponse.error()));
    await open();
    await reachReview({ analytics: true });
    await press('Enviar cadastro');
    expect(await screen.findByText(/^Sem conexão com a internet/)).toBeOnTheScreen();
    expect(granted).toEqual([]);
    refuseRegistration('already-onboarded', undefined, 409);
    server.use(meHandler('pending'));
    await press('Enviar cadastro');
    expect(await heading('Cadastro enviado')).toBeOnTheScreen();
    expect(granted).toEqual(['analytics after 1']);
  });

  it('goes back to change the name', async () => {
    await open();
    await reachReview();
    await press('Alterar: Nome completo');
    expect(await heading('Sobre você')).toBeOnTheScreen();
    expect(field('Nome completo')).toHaveDisplayValue('Maria Silva');
  });
});
