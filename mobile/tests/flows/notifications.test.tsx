import { onlineManager } from '@tanstack/react-query';
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { renderRouter } from 'expo-router/testing-library';
import * as WebBrowser from 'expo-web-browser';
import { http, HttpResponse } from 'msw';
import { AppState, Linking, Platform, type AppStateStatus } from 'react-native';

import {
  getGetBookingQueryKey,
  getGetInboxQueryKey,
  getListMyRidesQueryKey,
  getRevealBookingQueryKey,
} from '@/api/generated/endpoints';
import { getEnv } from '@/lib/config/env';
import { redirectSystemPath, usePendingLink } from '@/lib/linking';
import { askForNotificationsAfterRide } from '@/lib/notifications';
import { forgetDevice } from '@/lib/notifications/device';
import { queryClient } from '@/lib/query/client';
import { signOut } from '@/lib/session/sign-out';
import { useSessionStore } from '@/lib/session/store';
import { saveTokens } from '@/lib/session/tokens';
import { ICON_MAX_SCALE } from '@/ui/theme/theme';

import { push, tokenFor } from '../support/push';
import { event, id, offer, ridesFor } from '../support/rides';
import { consents, meHandler, problem, server, url } from '../support/server';
import { signedInAs } from '../support/session';
import { readStep, settle } from '../support/time';
import { cutTexts, loadUiFirst, setFontScale, smallTargets, topScreen } from '../support/ui';

/** The native side of links: what started the app. */
const mockPhone: { link: string | null } = { link: null };
jest.mock('../../node_modules/expo-linking/build/ExpoLinking', () => ({
  __esModule: true,
  default: { getLinkingURL: () => mockPhone.link },
}));

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);

const DEVICES = url('/api/v1/me/devices');
const WORSHIP = event(1, '2027-01-10');
const toEvent = { ref_type: 'event', ref_id: id(1), inbox_id: id(100) };
const read: unknown[] = [];
const devices: string[] = [];

const open = (initialUrl = '/') => renderRouter('./app', { initialUrl });
const heading = (name: string) => screen.findByRole('header', { name });

loadUiFirst(async () => {
  await signedInAs('approved');
  const view = await open();
  await heading('Eventos');
  return view;
});

beforeEach(() => {
  mockPhone.link = null;
  read.length = 0;
  devices.length = 0;
  Object.assign(getEnv(), { eas: { projectId: 'project' } });
  const device = async ({ request }: { request: Request }) => {
    const { expo_push_token } = (await request.json()) as { expo_push_token: string };
    devices.push(`${request.method} ${expo_push_token}`);
    return new HttpResponse(null, { status: 204 });
  };
  server.use(
    http.post(DEVICES, device),
    http.delete(DEVICES, device),
    http.get(url('/api/v1/events/:id'), ({ params }) =>
      params.id === WORSHIP.id ? HttpResponse.json(WORSHIP) : problem(404, 'event-not-found'),
    ),
    http.get(url('/api/v1/bookings/:id'), () => problem(404, 'booking-not-found')),
    http.post(url('/api/v1/me/inbox/read'), async ({ request }) => {
      read.push(await request.json());
      return HttpResponse.json({ unread_count: 0 });
    }),
  );
});
afterEach(async () => {
  await forgetDevice();
  setFontScale(1);
  queryClient.clear();
  delete getEnv().eas;
  delete getEnv().adminBaseUrl;
});

describe('a tapped push', () => {
  it('opens its screen from the background, and marks its notice', async () => {
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await act(async () => push.tap(toEvent));
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
    await waitFor(() => expect(read).toEqual([{ ids: [id(100)] }]));
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('opens its screen at a cold start, once', async () => {
    push.startByTap(toEvent);
    const tap = push.last();
    await signedInAs('approved');
    await open();
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
    expect(push.last()).toBeNull();
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    await heading('Eventos');
    // iOS hands the first tap to the listener too.
    await act(async () => {
      if (tap) push.repeatTap(tap);
    });
    expect(screen.queryByRole('header', { name: 'Culto de Domingo' })).toBeNull();
  });

  it('opens my offer from the background and at a cold start', async () => {
    const mine = ridesFor(WORSHIP, { offers: [offer()] });
    server.use(
      http.get(url('/api/v1/me/rides'), () =>
        HttpResponse.json({ items: [mine], next_cursor: null }),
      ),
    );
    const toOffer = { ref_type: 'offer', ref_id: offer().id, inbox_id: id(101) };
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await act(async () => push.tap(toOffer));
    expect(await screen.findByText('0 de 3 lugares ocupados')).toBeOnTheScreen();
    await screen.unmount();
    queryClient.clear();
    push.startByTap({ ...toOffer, inbox_id: id(102) });
    await open();
    expect(await screen.findByText('0 de 3 lugares ocupados')).toBeOnTheScreen();
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('from days ago does not open again when Android repeats it at a start', async () => {
    push.startByTap(toEvent);
    const tap = push.last();
    await AsyncStorage.setItem(
      'push-handled.v1',
      JSON.stringify([
        `${tap?.notification.request.identifier}:${tap?.notification.date}`,
        'a later one:1',
      ]),
    );
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await settle();
    expect(screen.queryByRole('header', { name: 'Culto de Domingo' })).toBeNull();
    expect(read).toEqual([]);
  });

  it('waits for the approval of a pending member', async () => {
    await signedInAs('pending');
    await open();
    await heading('Cadastro enviado');
    await act(async () => push.tap(toEvent));
    expect(screen.queryByRole('header', { name: 'Culto de Domingo' })).toBeNull();
    expect(read).toEqual([]);

    server.use(meHandler('approved'));
    await act(async () => push.tap({ ref_type: 'member_status', ref_id: id(9) }));
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('is not opened for the next person on the phone', async () => {
    await signedInAs('pending');
    await open();
    await heading('Cadastro enviado');
    await act(async () => push.tap(toEvent));
    await act(() => signOut('user'));
    await heading('Carona Solidária');
    await signedInAs('approved');
    await screen.unmount();
    await open();
    expect(await heading('Eventos')).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Culto de Domingo' })).toBeNull();
  });

  it.each([
    ['an event that is gone', { ref_type: 'event', ref_id: id(8) }, /Este evento não está mais/],
    ['a booking', { ref_type: 'booking', ref_id: id(8) }, /Esta carona não está mais/],
    ['a request', { ref_type: 'request', ref_id: id(8) }, /Esta carona não está mais/],
    ['an offer', { ref_type: 'offer', ref_id: id(8) }, /Esta carona não está mais/],
  ])('says that %s is not available', async (_what, data, text) => {
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await act(async () => push.tap(data));
    expect(await screen.findByText(text)).toBeOnTheScreen();
  });

  it.each([[{ ref_type: 'reveal', ref_id: id(1) }], [{ url: 'https://evil.example' }], [null]])(
    'with %j opens the events and nothing else',
    async (data) => {
      await signedInAs('approved');
      await open('/profile');
      await heading('Perfil');
      await act(async () => push.tap(data));
      expect(await heading('Eventos')).toBeOnTheScreen();
      expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
    },
  );

  it('moves a member whose account changed', async () => {
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    server.use(meHandler('rejected'));
    await act(async () => push.tap({ ref_type: 'member_status', ref_id: id(9) }));
    expect(await heading('Cadastro não aprovado')).toBeOnTheScreen();
  });
});

describe('a push for coordinators', () => {
  const CONSOLE = 'https://caronas.example.org/admin';
  const admin = { ref_type: 'admin', ref_id: id(9), url: 'https://evil.example', path: '/x' };

  it('opens the console at its fixed address, whatever else it carries', async () => {
    Object.assign(getEnv(), { adminBaseUrl: CONSOLE });
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await act(async () => push.tap(admin));
    await waitFor(() =>
      expect(jest.mocked(WebBrowser.openBrowserAsync).mock.calls).toEqual([[CONSOLE]]),
    );
  });

  it('opens nothing before the session gate', async () => {
    Object.assign(getEnv(), { adminBaseUrl: CONSOLE });
    await open();
    await heading('Carona Solidária');
    await act(async () => push.tap(admin));
    expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
  });

  it.each(['there is no address', 'the browser does not open'])(
    'opens the notices when %s',
    async (why) => {
      if (why !== 'there is no address') {
        Object.assign(getEnv(), { adminBaseUrl: CONSOLE });
        jest.mocked(WebBrowser.openBrowserAsync).mockRejectedValueOnce(new Error('none'));
      }
      await signedInAs('approved');
      await open();
      await heading('Eventos');
      await act(async () => push.tap(admin));
      expect(await heading('Avisos')).toBeOnTheScreen();
    },
  );
});

describe('a link', () => {
  const LINK = `caronasolidaria://event/${id(1)}`;
  /** Without a path the router asks the phone, as in the real app: `+native-intent` answers. */
  const openByLink = (link: string) => {
    mockPhone.link = link;
    return renderRouter('./app', { initialUrl: null as unknown as string });
  };
  /** What the router does with a link that reaches the running app. */
  const handOver = (link: string) =>
    act(async () => expect(redirectSystemPath({ path: link, initial: false })).toBeNull());

  it('opens after the sign-in and the approval, once', async () => {
    await openByLink(LINK);
    await heading('Carona Solidária');
    expect(screen.queryByRole('header', { name: 'Culto de Domingo' })).toBeNull();
    // Closed while waiting: only the device keeps the link.
    await screen.unmount();
    usePendingLink.setState({ link: null });
    await signedInAs('approved');
    await open();
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
    await screen.unmount();
    await open();
    expect(await heading('Eventos')).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Culto de Domingo' })).toBeNull();
  });

  it('starts the app of a member on its event', async () => {
    await signedInAs('approved');
    await openByLink(LINK);
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('opens its event in the running app', async () => {
    await signedInAs('approved');
    await open('/profile');
    await heading('Perfil');
    await handOver(LINK);
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
  });

  it('to any other screen only starts the app, or changes nothing', async () => {
    await signedInAs('approved');
    await openByLink('caronasolidaria://settings/licenses');
    expect(await heading('Eventos')).toBeOnTheScreen();
    await handOver('caronasolidaria://settings/licenses');
    await handOver(`caronasolidaria://event/${id(1)}/x`);
    expect(screen.queryByRole('header', { name: 'Licenças' })).toBeNull();
    expect(screen.getByRole('header', { name: 'Eventos' })).toBeOnTheScreen();
  });
});

describe('a push while the app is open', () => {
  it('shows the banner of the system and renews what it is about', async () => {
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    const handler = jest.mocked(Notifications.setNotificationHandler).mock.calls[0]?.[0];
    await expect(handler?.handleNotification({} as Notifications.Notification)).resolves.toEqual({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    });

    const keys = [
      getGetInboxQueryKey(),
      getListMyRidesQueryKey(),
      getGetBookingQueryKey(id(50)),
      getRevealBookingQueryKey(id(50)),
    ];
    // The tab bar has the inbox already.
    for (const key of keys.slice(1)) {
      queryClient.setQueryData(key as readonly unknown[], { items: [], next_cursor: null });
    }
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    await act(async () => push.receive({ ref_type: 'booking', ref_id: id(50) }));
    const renewed = (key: (typeof keys)[number]) =>
      invalidate.mock.calls.some(([filters]) =>
        queryClient
          .getQueryCache()
          .findAll(filters)
          .some(({ queryKey }) => queryKey[0] === key[0]),
      );
    // The contact of somebody is never read again because of a push.
    expect(keys.map(renewed)).toEqual([true, true, true, false]);
    invalidate.mockRestore();
  });

  it('shows nothing that is still for somebody who left', async () => {
    await signedInAs('pending');
    await open();
    await heading('Cadastro enviado');
    jest.mocked(Notifications.unregisterForNotificationsAsync).mockRejectedValue(new Error('off'));
    await AsyncStorage.setItem('push-registered.v1', 'leaving');
    const handler = jest.mocked(Notifications.setNotificationHandler).mock.calls[0]?.[0];
    const show = () => handler?.handleNotification({} as Notifications.Notification);
    await expect(show()).resolves.toMatchObject({ shouldShowBanner: false, shouldShowList: false });
    await AsyncStorage.removeItem('push-registered.v1');
    await expect(show()).resolves.toMatchObject({ shouldShowBanner: true });
    jest.mocked(Notifications.unregisterForNotificationsAsync).mockResolvedValue(undefined);
  });

  it('shows nothing once nobody is signed in', async () => {
    await open();
    await heading('Carona Solidária');
    const handler = jest.mocked(Notifications.setNotificationHandler).mock.calls[0]?.[0];
    await expect(
      handler?.handleNotification({} as Notifications.Notification),
    ).resolves.toMatchObject({ shouldShowBanner: false, shouldShowList: false });
  });
});

describe('the device', () => {
  const listeners: ((state: AppStateStatus) => void)[] = [];
  const foreground = () => act(async () => listeners.forEach((listener) => listener('active')));

  beforeEach(() => {
    listeners.length = 0;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
    });
  });

  it('is registered at every approved start, and when its token changes', async () => {
    push.set({ status: 'granted' });
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await waitFor(() => expect(devices).toEqual([`POST ${tokenFor('native-1')}`]));
    await foreground();
    await act(async () => push.roll('native-2'));
    await waitFor(() => expect(devices).toHaveLength(2));
    expect(devices[1]).toBe(`POST ${tokenFor('native-2')}`);
  });

  it('is registered when the permission was given in the settings', async () => {
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    expect(devices).toEqual([]);
    push.set({ status: 'granted' });
    await foreground();
    await waitFor(() => expect(devices).toHaveLength(1));
  });

  it('is turned off when the session ends without the API', async () => {
    push.set({ status: 'granted' });
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await waitFor(() => expect(devices).toHaveLength(1));
    await act(() => signOut('expired'));
    await heading('Carona Solidária');
    await waitFor(() =>
      expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1),
    );
    await forgetDevice();
    await expect(AsyncStorage.getItem('push-registered.v1')).resolves.toBeNull();
  });

  it.each([
    ['delete-account', ['Continuar', 'Excluir minha conta'], '/api/v1/me'],
    [
      'privacy-data',
      ['Retirar: Participação na igreja', 'Continuar', 'Retirar e desativar minha conta'],
      '/api/v1/me/consents/church_membership',
    ],
  ])('leaves the account before %s ends it', async (path, steps, call) => {
    const required = ['terms', 'privacy', 'location', 'church_membership'];
    push.set({ status: 'granted' });
    await signedInAs('approved', { consents: consents(required) });
    server.use(
      http.delete(url(call), () => {
        devices.push('the account ends');
        server.use(meHandler('suspended', undefined, { suspension_reason: 'consent_withdrawn' }));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await open(`/settings/${path}`);
    await waitFor(() => expect(devices).toHaveLength(1));
    for (const name of steps) {
      await screen.findByRole('button', { name });
      await readStep();
      await userEvent.press(screen.getByRole('button', { name }));
    }
    await waitFor(() => expect(devices).toHaveLength(3));
    expect(devices.slice(1)).toEqual([`DELETE ${tokenFor('native-1')}`, 'the account ends']);
    await settle();
    expect(devices).toHaveLength(3);
  });

  it('has the two Android channels, with exactly these ids', async () => {
    const os = Platform.OS;
    Platform.OS = 'android';
    await open();
    await heading('Carona Solidária');
    Platform.OS = os;
    expect(jest.mocked(Notifications.setNotificationChannelAsync).mock.calls).toEqual([
      ['caronas', { name: 'Caronas', importance: AndroidImportance.HIGH }],
      ['novidades', { name: 'Novidades', importance: AndroidImportance.DEFAULT }],
    ]);
  });
});

describe('S-81', () => {
  const TITLE = 'Quer ser avisado quando alguém responder?';
  const rideDone = () => act(() => askForNotificationsAfterRide());

  it('asks after a ride action, then the system asks, and the phone is registered', async () => {
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    expect(screen.queryByText(TITLE)).toBeNull();
    await rideDone();
    expect(await heading(TITLE)).toBeOnTheScreen();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    await userEvent.press(screen.getByRole('button', { name: 'Quero ser avisado' }));
    await waitFor(() => expect(devices).toEqual([`POST ${tokenFor('native-1')}`]));
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
  });

  it('goes away with "Agora não", without the question of the system', async () => {
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await rideDone();
    await userEvent.press(await screen.findByRole('button', { name: 'Agora não' }));
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    await rideDone();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it.each([1, 2])('cuts no text at size %s', async (scale) => {
    setFontScale(scale, 320);
    await signedInAs('approved');
    await open();
    await heading('Eventos');
    await rideDone();
    await heading(TITLE);
    expect(cutTexts(topScreen(screen.toJSON()), ICON_MAX_SCALE)).toEqual([]);
    expect(smallTargets(screen.toJSON())).toEqual([]);
  });
});

describe('S-61', () => {
  const PREFERENCES = url('/api/v1/me/notification-preferences');
  const patches: unknown[] = [];
  const settings = async () => {
    await signedInAs('approved');
    await open('/settings/notifications');
    await heading('Notificações');
  };
  const box = (name: RegExp) => screen.findByRole('checkbox', { name });

  beforeEach(() => {
    patches.length = 0;
    let saved = { discovery: true, announcements: true };
    server.use(
      http.get(PREFERENCES, () => HttpResponse.json(saved)),
      http.patch(PREFERENCES, async ({ request }) => {
        const change = (await request.json()) as Partial<typeof saved>;
        patches.push(change);
        saved = { ...saved, ...change };
        return HttpResponse.json(saved);
      }),
    );
  });

  it('changes the two choices, and says what is always on', async () => {
    await settings();
    await userEvent.press(await box(/^Novas caronas perto de você/));
    expect(await box(/^Novas caronas perto de você/)).not.toBeChecked();
    expect(await box(/^Novos eventos e mudanças/)).toBeChecked();
    await waitFor(() => expect(patches).toEqual([{ discovery: false }]));
    expect(screen.getByText(/sempre ligados, porque são importantes/)).toBeOnTheScreen();
    expect(screen.getByText(/^Entre 22h e 7h/)).toBeOnTheScreen();
  });

  it('keeps the last of several quick choices', async () => {
    await settings();
    const discovery = await box(/^Novas caronas/);
    await userEvent.press(discovery);
    await userEvent.press(await box(/^Novos eventos/));
    await userEvent.press(await box(/^Novas caronas/));
    await waitFor(() => expect(patches).toHaveLength(3));
    expect(patches.at(-1)).toEqual({ discovery: true });
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /^Novas caronas/ })).toBeChecked(),
    );
    expect(await box(/^Novos eventos/)).not.toBeChecked();
  });

  it('keeps a late answer from the next member', async () => {
    let answer: () => void = () => undefined;
    server.use(
      http.patch(PREFERENCES, async () => {
        await new Promise<void>((next) => (answer = next));
        return HttpResponse.json({ discovery: false, announcements: false });
      }),
    );
    await settings();
    await userEvent.press(await box(/^Novas caronas/));
    await settle();
    await act(async () => useSessionStore.setState({ memberId: 'somebody-else' }));
    await act(async () => answer());
    await settle();
    expect(screen.getByRole('checkbox', { name: /^Novos eventos/ })).toBeChecked();
  });

  it('takes a choice back that was not saved', async () => {
    server.use(http.patch(PREFERENCES, () => problem(500)));
    await settings();
    await userEvent.press(await box(/^Novas caronas/));
    expect(await screen.findByText(/^Algo deu errado do nosso lado/)).toBeOnTheScreen();
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /^Novas caronas/ })).toBeChecked(),
    );
  });

  it('shows the permission of the phone, and leads to its settings', async () => {
    push.set({ status: 'denied', canAskAgain: false });
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    await settings();
    await userEvent.press(
      await screen.findByRole('button', { name: /Desligadas: ligar nos Ajustes/ }),
    );
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('asks the system when it still can', async () => {
    await settings();
    await userEvent.press(await screen.findByRole('button', { name: /toque para ligar/ }));
    expect(await screen.findByLabelText('Notificações no celular, Ligadas')).toBeOnTheScreen();
    await waitFor(() => expect(devices).toHaveLength(1));
  });

  it('only tells the choices without a connection', async () => {
    await settings();
    await box(/^Novas caronas/);
    await act(async () => onlineManager.setOnline(false));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByLabelText('Novas caronas perto de você, Ligado')).toBeOnTheScreen();
  });

  it('can try again', async () => {
    server.use(http.get(PREFERENCES, () => problem(500), { once: true }));
    await settings();
    await userEvent.press(await screen.findByRole('button', { name: 'Tentar de novo' }));
    expect(await box(/^Novas caronas/)).toBeOnTheScreen();
  });

  it('goes back to the profile when a link opened it', async () => {
    await settings();
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(await heading('Perfil')).toBeOnTheScreen();
  });

  it('is not for somebody without approval', async () => {
    await saveTokens({ access: 'a', refresh: 'r' });
    server.use(meHandler('pending'));
    await open('/settings/notifications');
    expect(await heading('Cadastro enviado')).toBeOnTheScreen();
  });

  it.each([1, 2])('cuts no text at size %s', async (scale) => {
    setFontScale(scale, 320);
    await settings();
    await box(/^Novas caronas/);
    expect(cutTexts(topScreen(screen.toJSON()), ICON_MAX_SCALE)).toEqual([]);
    expect(smallTargets(screen.toJSON())).toEqual([]);
  });
});
