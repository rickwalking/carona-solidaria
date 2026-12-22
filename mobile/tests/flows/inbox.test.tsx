import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, userEvent, waitFor } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import { renderRouter } from 'expo-router/testing-library';
import { http, HttpResponse } from 'msw';
import { Linking } from 'react-native';

import { getGetInboxQueryKey } from '@/api/generated/endpoints';
import { NoticeKind, type EventRides, type InboxItemRead } from '@/api/generated/model';
import { noticeText } from '@/features/inbox/notice-text';
import { i18n } from '@/i18n';
import inboxTexts from '@/i18n/pt-BR/inbox.json';
import { openLink } from '@/lib/linking';
import { saveAnswers, usePushStore } from '@/lib/notifications';
import { queryClient } from '@/lib/query/client';
import { resolveSession } from '@/lib/session/boot';
import { signOut } from '@/lib/session/sign-out';
import { useSessionStore } from '@/lib/session/store';
import { ICON_MAX_SCALE } from '@/ui/theme/theme';

import { push } from '../support/push';
import { booking, event, id, offer, ridesFor } from '../support/rides';
import { problem, server, url } from '../support/server';
import { signedInAs } from '../support/session';
import { settle } from '../support/time';
import { cutTexts, loadUiFirst, setFontScale, smallTargets, topScreen } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);

const INBOX = url('/api/v1/me/inbox');
const READ = url('/api/v1/me/inbox/read');
const WORSHIP = event(1, '2027-01-10');

const notice = (n: number, changes: Partial<InboxItemRead> = {}): InboxItemRead => ({
  id: id(100 + n),
  kind: 'seat_requested',
  ref_type: 'booking',
  ref_id: id(50),
  created_at: '2027-01-05T12:15:00Z',
  read_at: null,
  ...changes,
});
const READ_AT = '2027-01-05T13:00:00Z';

const sent: unknown[] = [];
/** The API with these notices. It remembers what was read. */
function serve(items: InboxItemRead[], rides: EventRides[] = [], pageSize = 50) {
  let current = items;
  const unread = () => current.filter(({ read_at }) => read_at === null).length;
  server.use(
    http.get(INBOX, ({ request }) => {
      const from = Number(new URL(request.url).searchParams.get('cursor') ?? 0);
      const next = from + pageSize;
      return HttpResponse.json({
        items: current.slice(from, next),
        next_cursor: next < current.length ? String(next) : null,
        unread_count: unread(),
      });
    }),
    http.post(READ, async ({ request }) => {
      const body = (await request.json()) as { all?: boolean; ids?: string[] };
      sent.push(body);
      current = current.map((item) =>
        body.all || body.ids?.includes(item.id) ? { ...item, read_at: READ_AT } : item,
      );
      return HttpResponse.json({ unread_count: unread() });
    }),
    http.get(url('/api/v1/events'), () =>
      HttpResponse.json({ items: [WORSHIP], next_cursor: null }),
    ),
    http.get(url('/api/v1/events/:id'), () => HttpResponse.json(WORSHIP)),
    http.get(url('/api/v1/bookings/:id'), () => problem(404, 'booking-not-found')),
    http.get(url('/api/v1/me/rides'), () => HttpResponse.json({ items: rides, next_cursor: null })),
  );
}

const open = () => renderRouter('./app', { initialUrl: '/inbox' });
const heading = (name: string) => screen.findByRole('header', { name });
const row = (name: RegExp) => screen.findByRole('button', { name });

loadUiFirst(async () => {
  await signedInAs('approved');
  const view = await open();
  await heading('Avisos');
  return view;
});

beforeEach(async () => {
  sent.length = 0;
  await signedInAs('approved');
});
afterEach(() => {
  setFontScale(1);
  queryClient.clear();
});

describe('the texts', () => {
  const known = { events: [WORSHIP], rides: [] as EventRides[] };
  const t = i18n.getFixedT('pt-BR', 'inbox');
  const text = (kind: string, ref_id: string, things = known) =>
    noticeText(t, { kind: kind as InboxItemRead['kind'], ref_id }, things);

  it('has one for every kind, and one for a kind of a newer API', () => {
    const { unknown, ...kinds } = inboxTexts.kinds;
    expect(Object.keys(kinds).sort()).toEqual(Object.values(NoticeKind).sort());
    for (const [kind, expected] of Object.entries(kinds)) {
      expect(text(kind, id(9))).toBe(expected);
    }
    expect(text('from_the_future', id(9))).toBe(unknown);
  });

  it('names the event when the app knows it', () => {
    expect(text('event_rescheduled', id(1))).toBe('O evento Culto de Domingo foi remarcado');
    expect(text('event_published', id(1))).toBe('Novo evento: Culto de Domingo');
  });

  it.each([
    ['seat_requested', { role: 'driver' }, 'Marcos pediu um lugar na sua carona'],
    [
      'ride_invited',
      { role: 'passenger', initiated_by: 'driver' },
      'Marcos convidou você para uma carona',
    ],
    [
      'booking_accepted',
      { role: 'passenger', initiated_by: 'passenger' },
      'Marcos aceitou seu pedido de lugar',
    ],
    ['booking_accepted', { role: 'driver', initiated_by: 'driver' }, 'Marcos aceitou seu convite'],
    [
      'booking_accepted',
      { role: 'driver', initiated_by: 'passenger' },
      'Sua carona foi confirmada',
    ],
    [
      'seat_requested',
      { counterpart: { first_name: null, tile: 1 } },
      'Novo pedido de lugar na sua carona',
    ],
  ] as const)('names the person of a booking: %s %j', (kind, changes, expected) => {
    const mine = booking(changes as Parameters<typeof booking>[0]);
    const rides = [
      ridesFor(
        WORSHIP,
        mine.role === 'driver' ? { offers: [offer({ bookings: [mine] })] } : { bookings: [mine] },
      ),
    ];
    expect(text(kind, mine.id, { ...known, rides })).toBe(expected);
  });
});

it('lists the notices, tells unread ones apart, and counts them on tab and icon', async () => {
  serve([
    notice(1),
    notice(2, { kind: 'event_rescheduled', ref_type: 'event', ref_id: id(1), read_at: READ_AT }),
  ]);
  await open();
  expect(
    await row(
      /^Não lido\. Novo pedido de lugar na sua carona\. terça-feira, 5 de janeiro, 9 e 15\.$/,
    ),
  ).toBeOnTheScreen();
  expect(await row(/^O evento Culto de Domingo foi remarcado\. /)).toBeOnTheScreen();
  expect(screen.getByRole('tab', { name: 'Avisos, 1 não lido' })).toBeSelected();
  expect(Notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(1);
  expect(screen.getByText('Avisos com mais de 90 dias são apagados.')).toBeOnTheScreen();
});

it('marks a notice as read and opens what it is about', async () => {
  serve([notice(1, { kind: 'event_published', ref_type: 'event', ref_id: id(1) }), notice(2)]);
  await open();
  await userEvent.press(await row(/^Não lido\. Novo evento/));
  expect(await heading('Culto de Domingo')).toBeOnTheScreen();
  expect(sent).toEqual([{ ids: [id(101)] }]);
  await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
  expect(await row(/^Novo evento/)).toBeOnTheScreen();
  expect(screen.getByRole('tab', { name: 'Avisos, 1 não lido' })).toBeOnTheScreen();
});

it('does not mark a notice twice', async () => {
  serve([notice(1, { read_at: READ_AT })]);
  await open();
  await userEvent.press(await row(/^Novo pedido/));
  expect(await screen.findByText('Esta carona não está mais disponível.')).toBeOnTheScreen();
  expect(sent).toEqual([]);
});

it('leads a driver to the offer, where the request can be answered', async () => {
  const asked = booking({
    role: 'driver',
    status: 'pending',
    counterpart: { first_name: 'José', tile: 21 },
  });
  serve([notice(1, { ref_type: 'booking', ref_id: asked.id })]);
  const mine = ridesFor(WORSHIP, { offers: [offer({ bookings: [asked] })] });
  server.use(
    http.get(url('/api/v1/me/rides'), () =>
      HttpResponse.json({ items: [mine], next_cursor: null }),
    ),
    http.get(url('/api/v1/me/location'), () =>
      HttpResponse.json({ area_point: null, changes_left_today: 3 }),
    ),
    http.get(url('/api/v1/bookings/:id'), () => HttpResponse.json(asked)),
  );
  await open();
  await userEvent.press(await row(/^Não lido/));
  await userEvent.press(await screen.findByRole('button', { name: 'Ver minha oferta' }));
  expect(await screen.findByRole('button', { name: 'Aceitar: José' })).toBeOnTheScreen();
  // A link can name the offer itself.
  await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
  await act(async () => openLink({ ref_type: 'offer', ref_id: id(51) }));
  expect(await screen.findByRole('button', { name: 'Recusar: José' })).toBeOnTheScreen();
});

it('marks all as read, on the tab and the icon too', async () => {
  serve([notice(1), notice(2)]);
  await open();
  await userEvent.press(await screen.findByRole('button', { name: 'Marcar todos como lidos' }));
  await waitFor(() => expect(sent).toEqual([{ all: true }]));
  expect(await screen.findByRole('tab', { name: 'Avisos' })).toBeOnTheScreen();
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Marcar todos como lidos' })).toBeNull(),
  );
  expect(Notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(0);
});

it('takes it back and says so when the API did not get it', async () => {
  serve([notice(1)]);
  server.use(http.post(READ, () => problem(500)));
  await open();
  await userEvent.press(await screen.findByRole('button', { name: 'Marcar todos como lidos' }));
  expect(
    await screen.findByText('Algo deu errado do nosso lado. Tente de novo em alguns minutos.'),
  ).toBeOnTheScreen();
  expect(await row(/^Não lido/)).toBeOnTheScreen();
});

it('takes it back also when the list cannot be loaded again', async () => {
  serve([notice(1), notice(2)]);
  await open();
  await waitFor(() => expect(screen.getAllByRole('button', { name: /^Não lido/ })).toHaveLength(2));
  server.use(
    http.post(READ, () => problem(500)),
    http.get(INBOX, () => problem(500)),
  );
  await userEvent.press(screen.getByRole('button', { name: 'Marcar todos como lidos' }));
  await waitFor(() => expect(screen.getAllByRole('button', { name: /^Não lido/ })).toHaveLength(2));
  expect(screen.getByRole('tab', { name: 'Avisos, 2 não lidos' })).toBeOnTheScreen();
});

it('does not touch the list of the next member with a late answer', async () => {
  serve([notice(1)]);
  await open();
  await row(/^Não lido/);
  let answer: () => void = () => undefined;
  server.use(
    http.post(READ, async () => {
      await new Promise<void>((next) => (answer = next));
      return HttpResponse.json({ unread_count: 7 });
    }),
    // Nothing may hide a wrong number.
    http.get(INBOX, () => new Promise<never>(() => undefined)),
  );
  await userEvent.press(screen.getByRole('button', { name: 'Marcar todos como lidos' }));
  await settle();
  await act(async () => useSessionStore.setState({ memberId: 'somebody-else' }));
  await act(async () => answer());
  await settle();
  expect(screen.queryByRole('tab', { name: 'Avisos, 7 não lidos' })).toBeNull();
});

it('shows the number on the icon once the phone allows it', async () => {
  serve([notice(1)]);
  await open();
  await row(/^Não lido/);
  jest.mocked(Notifications.setBadgeCountAsync).mockClear();
  await act(async () => usePushStore.setState({ permission: 'granted' }));
  expect(Notifications.setBadgeCountAsync).toHaveBeenLastCalledWith(1);
});

describe('more pages', () => {
  const scroll = (y: number) =>
    act(async () => {
      const list = screen.container.queryAll(({ props }) => props.onScroll !== undefined)[0];
      if (!list) throw new Error('No list');
      await fireEvent(list, 'scroll', {
        nativeEvent: {
          contentOffset: { x: 0, y },
          contentSize: { width: 390, height: 4000 },
          layoutMeasurement: { width: 390, height: 800 },
        },
      });
    });
  const rows = () => screen.queryAllByRole('button', { name: /Novo pedido/ });

  it('come when the end is near, and only then', async () => {
    serve(
      [1, 2, 3].map((n) => notice(n)),
      [],
      2,
    );
    await open();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.queryByText(/90 dias/)).toBeNull();
    await scroll(0);
    expect(rows()).toHaveLength(2);
    await scroll(3000);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.getByText(/90 dias/)).toBeOnTheScreen();
  });

  it('come after a refresh that was running when the end was reached', async () => {
    serve(
      [1, 2, 3].map((n) => notice(n)),
      [],
      2,
    );
    await open();
    await waitFor(() => expect(rows()).toHaveLength(2));
    let answer: () => void = () => undefined;
    server.use(
      http.get(INBOX, () => new Promise<undefined>((done) => (answer = () => done(undefined))), {
        once: true,
      }),
    );
    await act(async () => void queryClient.refetchQueries({ queryKey: getGetInboxQueryKey() }));
    await scroll(3000);
    expect(rows()).toHaveLength(2);
    await act(async () => answer());
    await waitFor(() => expect(rows()).toHaveLength(3));
  });

  it('can be asked for again when one failed', async () => {
    serve(
      [1, 2, 3].map((n) => notice(n)),
      [],
      2,
    );
    await open();
    await waitFor(() => expect(rows()).toHaveLength(2));
    let failures = 0;
    server.use(
      http.get(
        INBOX,
        () => {
          failures += 1;
          return problem(500);
        },
        { once: true },
      ),
    );
    await scroll(3000);
    const retry = await screen.findByRole('button', { name: 'Tentar de novo' });
    await scroll(3100);
    expect(failures).toBe(1);
    expect(rows()).toHaveLength(2);
    await userEvent.press(retry);
    await waitFor(() => expect(rows()).toHaveLength(3));
  });
});

it('explains the empty list, with a text of the church', async () => {
  serve([]);
  await open();
  expect(await screen.findByText(/^Nenhum aviso por enquanto\./)).toBeOnTheScreen();
  expect(screen.getByText(/^Texto [12]$/)).toBeOnTheScreen();
  expect(screen.getByRole('tab', { name: 'Avisos' })).toBeSelected();
});

it('can try again when nothing could be loaded', async () => {
  server.use(http.get(INBOX, () => problem(500)));
  await open();
  await screen.findByText('O serviço está com instabilidade. Tente de novo em alguns minutos.');
  serve([notice(1)]);
  await userEvent.press(screen.getByRole('button', { name: 'Tentar de novo' }));
  expect(await row(/^Não lido/)).toBeOnTheScreen();
});

describe('without a connection', () => {
  const online = (value: boolean) => act(async () => onlineManager.setOnline(value));

  it('shows what it has, and offers nothing that needs the API', async () => {
    serve([notice(1)]);
    await open();
    await row(/^Não lido/);
    await online(false);
    expect(screen.getByText(/^Sem conexão\. Mostrando informações de /)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Marcar todos como lidos' })).toBeNull();
  });

  it('leaves a notice unread that it cannot mark', async () => {
    serve([notice(1)]);
    await open();
    await row(/^Não lido/);
    await online(false);
    await userEvent.press(await row(/^Não lido/));
    await userEvent.press(await screen.findByRole('button', { name: 'Voltar' }));
    await row(/^Não lido/);
    expect(sent).toEqual([]);
    expect(screen.getByRole('tab', { name: 'Avisos, 1 não lido' })).toBeOnTheScreen();
  });

  it('says that there is nothing yet', async () => {
    onlineManager.setOnline(false);
    await open();
    expect(await screen.findByText(/seus avisos aparecem aqui/)).toBeOnTheScreen();
  });
});

describe('when notifications are off', () => {
  const OFF = 'As notificações estão desligadas. Você ainda vê tudo aqui.';

  it('says so once, with the way to the settings', async () => {
    push.set({ status: 'denied', canAskAgain: false });
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    serve([notice(1)]);
    await open();
    expect(await screen.findByText(OFF)).toBeOnTheScreen();
    await userEvent.press(screen.getByRole('button', { name: 'Ligar notificações' }));
    expect(openSettings).toHaveBeenCalledTimes(1);
    await userEvent.press(screen.getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByText(OFF)).toBeNull();
  });

  it('says so to the next member too', async () => {
    push.set({ status: 'denied', canAskAgain: false });
    serve([notice(1)]);
    await open();
    await screen.findByText(OFF);
    await act(() => signOut('user'));
    await heading('Carona Solidária');
    await signedInAs('approved');
    await act(() => resolveSession());
    await userEvent.press(await screen.findByRole('tab', { name: /^Avisos/ }));
    expect(await screen.findByText(OFF)).toBeOnTheScreen();
  });

  it('does not complain before anybody was asked, as on a new Android phone', async () => {
    push.set({ status: 'denied', canAskAgain: true });
    serve([notice(1)]);
    await open();
    await row(/^Não lido/);
    expect(screen.queryByText(OFF)).toBeNull();
    await act(() => saveAnswers({ systemAsked: true }));
    expect(screen.getByText(OFF)).toBeOnTheScreen();
  });
});

it.each([1, 1.5, 2])('cuts no text at size %s on a narrow phone', async (scale) => {
  setFontScale(scale, 320);
  push.set({ status: 'denied', canAskAgain: false });
  serve([notice(1), notice(2, { kind: 'deletion_failed', ref_type: 'admin', read_at: READ_AT })]);
  await open();
  await row(/^Não lido/);
  expect(cutTexts(topScreen(screen.toJSON()), ICON_MAX_SCALE)).toEqual([]);
  expect(smallTargets(screen.toJSON())).toEqual([]);
});
