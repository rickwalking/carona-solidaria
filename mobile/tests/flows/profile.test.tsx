import { fireEvent, screen, userEvent } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { http, HttpResponse } from 'msw';
import { Linking } from 'react-native';

import type { LocationRead } from '@/api/generated/model';
import { ProfileScreen, type ProfileLinks } from '@/features/profile';
import { ICON_MAX_SCALE } from '@/ui/theme/theme';

import { push } from '../support/push';
import { configHandler, consents, meHandler, problem, server, url } from '../support/server';
import { signedInAs } from '../support/session';
import { cutTexts, loadUiFirst, setFontScale, smallTargets } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

const REQUIRED = ['terms', 'privacy', 'location', 'church_membership'];
const MARIA = { name: 'Maria Silva', phone: '+5511987654321', consents: consents(REQUIRED) };

const user = userEvent.setup();
const open = (initialUrl: string) => renderRouter('./app', { initialUrl });
const heading = (name: string) => screen.findByRole('header', { name });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => user.press(button(name));

afterEach(() => jest.restoreAllMocks());

describe('S-60', () => {
  beforeEach(() => signedInAs('approved', MARIA));

  it('shows the church, the member, the version and a text of the church', async () => {
    await open('/profile');
    await heading('Perfil');
    expect(screen.getByRole('header', { name: 'Igreja Exemplo' })).toBeOnTheScreen();
    expect(button('Você, Maria Silva, (11) 98765-4321')).toBeOnTheScreen();
    expect(screen.getByText('Versão 0.1.0')).toBeOnTheScreen();
    expect(screen.getByText('Texto 3')).toBeOnTheScreen();
  });

  it('has no row for a screen that does not exist yet', async () => {
    await open('/profile');
    await heading('Perfil');
    await screen.findByRole('button', { name: 'Sua região, Ainda não definida' });
    const names = screen
      .getAllByRole('button')
      .map((node) => String(node.props.accessibilityLabel));
    expect(names).toEqual([
      'Você, Maria Silva, (11) 98765-4321',
      'Sua região, Ainda não definida',
      'Notificações',
      'Pessoas bloqueadas',
      'Privacidade e dados',
      'Licenças',
      'Sair',
      'Excluir minha conta',
    ]);
  });

  it.each([
    [/^Você/, 'Editar dados'],
    ['Notificações', 'Notificações'],
    ['Privacidade e dados', 'Privacidade e dados'],
    ['Licenças', 'Licenças'],
    ['Excluir minha conta', 'Excluir minha conta'],
  ])('opens %s and comes back', async (row, title) => {
    await open('/profile');
    await heading('Perfil');
    await press(row);
    await heading(title);
    await press('Voltar');
    expect(await heading('Perfil')).toBeOnTheScreen();
  });

  it('says on the row and on the tab that the phone lets no notification through', async () => {
    push.set({ status: 'denied', canAskAgain: false });
    await open('/profile');
    await heading('Perfil');
    expect(
      await screen.findByRole('tab', { name: 'Perfil, notificações desligadas' }),
    ).toBeTruthy();
    await press('Notificações, Desligadas nos Ajustes');
    await heading('Notificações');
    await press('Voltar');
    await heading('Perfil');
  });

  it.each([
    [null, 'granted', 'Perfil, falta sua região'],
    [null, 'denied', 'Perfil, falta sua região, notificações desligadas'],
    [{ lat: -10.48, lng: -20.24 }, 'denied', 'Perfil, notificações desligadas'],
    [{ lat: -10.48, lng: -20.24 }, 'granted', 'Perfil'],
  ] as const)('marks the tab for what is missing: %j, %s', async (area_point, status, name) => {
    push.set({ status, canAskAgain: false });
    server.use(
      http.get(url('/api/v1/me/location'), () =>
        HttpResponse.json({ area_point, changes_left_today: 3 }),
      ),
    );
    await open('/');
    expect(await screen.findByRole('tab', { name })).toBeOnTheScreen();
  });

  it.each(['edit-profile', 'privacy-data', 'delete-account'])(
    'has a way back from %s when a link opened it',
    async (path) => {
      await open(`/settings/${path}`);
      await user.press(await screen.findByRole('button', { name: 'Voltar' }));
      const home = path === 'delete-account' ? 'Eventos' : 'Perfil';
      expect(await heading(home)).toBeOnTheScreen();
    },
  );

  it('opens the contact of the coordination', async () => {
    server.use(configHandler({ support_contact: 'https://example.org/ajuda' }));
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await open('/profile');
    await user.press(await screen.findByRole('button', { name: 'Ajuda e contato da coordenação' }));
    expect(openURL).toHaveBeenCalledWith('https://example.org/ajuda');
  });

  it('asks before it signs out', async () => {
    const left = jest.fn(() => new HttpResponse(null, { status: 204 }));
    server.use(http.post(url('/api/v1/auth/logout'), left));
    await open('/profile');
    await heading('Perfil');
    await press('Sair');
    expect(screen.getByText('Quer sair do app neste celular?')).toBeOnTheScreen();
    await press('Cancelar');
    expect(screen.queryByText('Quer sair do app neste celular?')).toBeNull();
    expect(left).not.toHaveBeenCalled();
    await press('Sair');
    await press('Sair');
    expect(await heading('Carona Solidária')).toBeOnTheScreen();
    expect(left).toHaveBeenCalledTimes(1);
  });

  it('says that a required consent is missing', async () => {
    server.use(meHandler('approved', undefined, { ...MARIA, consents: consents(['terms']) }));
    await open('/profile');
    await heading('Perfil');
    expect(button('Privacidade e dados, Falta um consentimento')).toBeOnTheScreen();
  });

  it('goes on without a logo that cannot be loaded', async () => {
    await open('/profile');
    await heading('Perfil');
    const [logo] = screen.container.queryAll(({ type }) => type === 'Image');
    if (!logo) throw new Error('No logo');
    expect(logo.props.source).toEqual({ uri: 'https://example.org/logo.png' });
    await fireEvent(logo, 'error');
    expect(screen.container.queryAll(({ type }) => type === 'Image')).toHaveLength(0);
  });
});

describe('S-60, rows of other stories', () => {
  const LINKS: ProfileLinks = {
    homeArea: '/events',
    notifications: { href: '/inbox', denied: false },
    blocked: '/my-rides',
  };
  const region = (changes: Partial<LocationRead>) =>
    server.use(
      http.get(url('/api/v1/me/location'), () =>
        HttpResponse.json({
          area_point: { lat: -10.5, lng: -20.25 },
          changes_left_today: 2,
          ...changes,
        }),
      ),
    );
  const show = async (links: ProfileLinks = LINKS) => {
    await signedInAs('approved', MARIA);
    await renderRouter(
      {
        index: () => <ProfileScreen {...links} />,
        _layout: jest.requireActual('../../app/_layout'),
      },
      { initialUrl: '/' },
    );
    await heading('Perfil');
  };
  const tags = () => {
    const { ICONS } = jest.requireActual<typeof import('@/ui/draw/icons')>('@/ui/draw/icons');
    return screen.container.queryAll(({ props }) => props.d === ICONS.tag.d).length;
  };

  it.each([
    [3, 'Definida. Pode mudar mais 3 vezes hoje.'],
    [1, 'Definida. Pode mudar mais 1 vez hoje.'],
    [0, 'Definida. Você pode mudar de novo amanhã.'],
  ])('with %i changes left today', async (changes_left_today, text) => {
    region({ changes_left_today });
    await show();
    expect(await screen.findByRole('button', { name: `Sua região, ${text}` })).toBeOnTheScreen();
    expect(button('Notificações')).toBeOnTheScreen();
    expect(button('Pessoas bloqueadas')).toBeOnTheScreen();
    expect(tags()).toBe(0);
  });

  it('marks a missing region and notifications that the phone does not allow', async () => {
    region({ area_point: null, changes_left_today: 3 });
    await show({ ...LINKS, notifications: { href: '/inbox', denied: true } });
    expect(
      await screen.findByRole('button', { name: 'Sua região, Ainda não definida' }),
    ).toBeOnTheScreen();
    expect(button('Notificações, Desligadas nos Ajustes')).toBeOnTheScreen();
    expect(tags()).toBe(2);
  });

  it.each([1, 1.5, 2])('cuts no text at size %s on a narrow phone', async (fontScale) => {
    setFontScale(fontScale, 320);
    region({ area_point: null, changes_left_today: 3 });
    await show({ ...LINKS, notifications: { href: '/inbox', denied: true } });
    await screen.findByRole('button', { name: 'Sua região, Ainda não definida' });
    await press('Sair');
    const tree = screen.toJSON();
    expect(cutTexts(tree, ICON_MAX_SCALE)).toEqual([]);
    expect(smallTargets(tree)).toEqual([]);
    setFontScale(1);
  });

  it('keeps the row when the region cannot be loaded', async () => {
    server.use(http.get(url('/api/v1/me/location'), () => problem(403, 'consent-required')));
    await show();
    expect(button('Sua região')).toBeOnTheScreen();
  });
});
