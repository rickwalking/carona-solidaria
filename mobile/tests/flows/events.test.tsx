import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager, QueryClient, useQuery } from '@tanstack/react-query';
import { persistQueryClientSave } from '@tanstack/react-query-persist-client';
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { http, HttpResponse } from 'msw';
import { useEffect } from 'react';
import { AccessibilityInfo, Linking, Platform, Text } from 'react-native';

import { apiFetch } from '@/api/client';
import { getGetEventQueryKey, getListEventsQueryKey } from '@/api/generated/endpoints';
import type { EventRead, EventRides } from '@/api/generated/model';
import { ApiProblem } from '@/api/problem';
import { EventScreen, EventsScreen, type EventRidesSlot } from '@/features/events';
import { queryClient } from '@/lib/query/client';
import { persistOptionsFor } from '@/lib/query/persistence';
import { saveTokens } from '@/lib/session/tokens';
import { ICON_MAX_SCALE } from '@/ui/theme/theme';

import {
  CONFIG,
  configHandler,
  MEMBER_ID,
  meHandler,
  problem,
  server,
  url,
} from '../support/server';
import { booking, event, id, NOW, offer, request, ridesFor } from '../support/rides';
import { signedInAs } from '../support/session';
import { cutTexts, loadUiFirst, nodesOf, setFontScale, smallTargets } from '../support/ui';

const PRAYER = event(1, '2027-01-06', {
  title: 'Reunião de oração',
  starts_at: '2027-01-06T19:30:00-03:00',
  ends_at: '2027-01-06T21:00:00-03:00',
});
const WORSHIP = event(2, '2027-01-10');
const NEXT = event(3, '2027-01-17', { title: 'Culto da próxima semana' });
const LATER = event(4, '2027-02-07', { title: 'Batismo' });

const page = (items: unknown[]) => HttpResponse.json({ items, next_cursor: null });

/** The API with these events and rides of mine. */
function serve(events: EventRead[], rides: EventRides[] = []) {
  server.use(
    http.get(url('/api/v1/events'), () => page(events)),
    http.get(url('/api/v1/events/:id'), ({ params }) => {
      const found = events.find((item) => item.id === params.id);
      return found ? HttpResponse.json(found) : problem(404, 'event-not-found');
    }),
    http.get(url('/api/v1/me/rides'), () => page(rides)),
  );
}

const open = (initialUrl = '/events') => renderRouter('./app', { initialUrl });
const heading = (name: string) => screen.findByRole('header', { name });
const row = (name: RegExp) => screen.findByRole('button', { name });
const online = (value: boolean) => act(async () => onlineManager.setOnline(value));

// Only the date: everything else still runs on real timers.
const REAL = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'queueMicrotask',
  'nextTick',
  'performance',
  'hrtime',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
] as const;

loadUiFirst(async () => {
  await signedInAs('approved');
  const view = await open();
  await heading('Eventos');
  return view;
});

beforeEach(async () => {
  jest.useFakeTimers({ now: NOW, doNotFake: [...REAL] });
  await signedInAs('approved');
});
afterEach(() => {
  setFontScale(1);
  queryClient.clear();
  jest.useRealTimers();
});

describe('the list', () => {
  it('shows the events by week, with my part in them', async () => {
    serve(
      [PRAYER, WORSHIP, NEXT, LATER],
      [ridesFor(PRAYER, { bookings: [booking()] }), ridesFor(WORSHIP, { offers: [offer()] })],
    );
    await open();
    expect(
      await row(
        /^Reunião de oração, quarta-feira, 6 de janeiro, 19 e 30, Igreja Exemplo\. Você vai de carona\.$/,
      ),
    ).toBeOnTheScreen();
    expect(await row(/^Culto de Domingo, .* Você oferece carona\.$/)).toBeOnTheScreen();
    expect(
      await row(/^Batismo, domingo, 7 de fevereiro, 9 horas, Igreja Exemplo\.$/),
    ).toBeOnTheScreen();
    const titles = screen.getAllByRole('header').map(({ props }) => props.children as unknown);
    expect(titles).toEqual(['Eventos', 'Esta semana', 'Próxima semana', 'Mais adiante']);
  });

  it('reads every page', async () => {
    server.use(
      http.get(url('/api/v1/events'), ({ request }) =>
        new URL(request.url).searchParams.get('cursor') === 'two'
          ? page([LATER])
          : HttpResponse.json({ items: [WORSHIP], next_cursor: 'two' }),
      ),
    );
    await open();
    expect(await row(/^Batismo/)).toBeOnTheScreen();
    expect(await row(/^Culto de Domingo/)).toBeOnTheScreen();
  });

  it('says what it loads, but only after a moment', async () => {
    let answer = () => undefined as void;
    const waiting = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.get(url('/api/v1/events'), async () => {
        await waiting;
        return page([WORSHIP]);
      }),
    );
    await open();
    await heading('Eventos');
    expect(screen.queryByText('Carregando eventos')).toBeNull();
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    expect(await screen.findByText('Carregando eventos')).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledWith('Carregando eventos');
    answer();
    expect(await row(/^Culto de Domingo/)).toBeOnTheScreen();
    expect(screen.queryByText('Carregando eventos')).toBeNull();
  });

  it('is empty with a text of the church, when it has one', async () => {
    await open();
    expect(await screen.findByText(/^Nenhum evento marcado por enquanto\./)).toBeOnTheScreen();
    expect(await screen.findByText(/^Texto [12]$/)).toBeOnTheScreen();
    await screen.unmount();
    server.use(
      configHandler(
        { devotional: CONFIG.devotional.filter((v) => v.placement !== 'empty_state') },
        '"2"',
      ),
    );
    await open();
    expect(await screen.findByText(/^Nenhum evento marcado por enquanto\./)).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText(/^Texto/)).toBeNull());
  });

  it('offers another try when it cannot be loaded', async () => {
    server.use(http.get(url('/api/v1/events'), () => problem(503)));
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'O serviço está com instabilidade. Tente de novo em alguns minutos.',
    );
    serve([WORSHIP]);
    await userEvent.press(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await row(/^Culto de Domingo/)).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the events when my rides cannot be loaded, and says so', async () => {
    serve([WORSHIP]);
    server.use(http.get(url('/api/v1/me/rides'), () => problem(500)));
    await open();
    expect(await row(/^Culto de Domingo/)).toBeOnTheScreen();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^O serviço está com instabilidade/);
    serve([WORSHIP], [ridesFor(WORSHIP, { offers: [offer()] })]);
    await userEvent.press(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await row(/Você oferece carona/)).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('loads again when it is pulled, but not without a connection', async () => {
    serve([WORSHIP]);
    await open();
    await row(/^Culto de Domingo/);
    const control = () => {
      const [list] = screen.container.queryAll(({ props }) => Boolean(props.refreshControl));
      return (
        list?.props.refreshControl as { props: { onRefresh: () => void; refreshing: boolean } }
      ).props;
    };
    serve([WORSHIP, LATER]);
    await act(async () => control().onRefresh());
    expect(await row(/^Batismo/)).toBeOnTheScreen();
    await waitFor(() => expect(control().refreshing).toBe(false));
    await online(false);
    await act(async () => control().onRefresh());
    // It would turn until there is a connection.
    expect(control().refreshing).toBe(false);
    expect(queryClient.getQueryCache().findAll({ fetchStatus: 'paused' })).toEqual([]);
  });

  it('has a place for the next ride in the header', async () => {
    await renderRouter(
      {
        index: () => (
          <EventsScreen
            nextRide={{
              figure: (size) => <Text>{`figura ${size}`}</Text>,
              figureSize: 144,
              children: <Text>próxima</Text>,
              below: <Text>detalhes</Text>,
            }}
          />
        ),
      },
      {
        wrapper: Queries,
      },
    );
    for (const text of ['figura 144', 'próxima', 'detalhes']) {
      expect(screen.getByText(text)).toBeOnTheScreen();
    }
  });
});

describe('one event', () => {
  it('opens from the list and goes back', async () => {
    serve([PRAYER, WORSHIP]);
    await open();
    await userEvent.press(await row(/^Reunião de oração/));
    expect(await heading('Reunião de oração')).toBeOnTheScreen();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByText('Quarta, 6 de jan.')).toBeOnTheScreen();
    expect(screen.getByText('19h30 às 21h')).toBeOnTheScreen();
    expect(
      screen.getByLabelText('quarta-feira, 6 de janeiro, das 19 e 30 às 21 horas'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Igreja Exemplo')).toBeOnTheScreen();
    expect(
      screen.getAllByRole('button').map(({ props }) => props.accessibilityLabel as string),
    ).toEqual(['Voltar', 'Preciso de carona', 'Ofereço carona', 'Definir minha região']);
    expect(screen.queryByText(/^Ida:/)).toBeNull();
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('goes back to the events when a link opened it', async () => {
    serve([WORSHIP]);
    await open(`/event/${WORSHIP.id}`);
    await heading('Culto de Domingo');
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('shows what the organizers wrote about it, below the place', async () => {
    serve([{ ...WORSHIP, description: 'Entrada pela lateral.' }]);
    await open(`/event/${WORSHIP.id}`);
    expect(await screen.findByText('Entrada pela lateral.')).toBeOnTheScreen();
    const texts = nodesOf(screen.toJSON()).flatMap(({ type, children }) =>
      type === 'Text' ? [String(children?.[0])] : [],
    );
    expect(texts.indexOf('Entrada pela lateral.')).toBeGreaterThan(texts.indexOf('Igreja Exemplo'));
  });

  it('shows both days of an event that ends on another one', async () => {
    serve([{ ...WORSHIP, ends_at: '2027-01-12T12:00:00-03:00' }]);
    await open(`/event/${WORSHIP.id}`);
    expect(await screen.findByText('Domingo, 10 de jan. · 9h')).toBeOnTheScreen();
    expect(screen.getByText('até terça, 12 de jan. · 12h')).toBeOnTheScreen();
  });

  it('says my status for each way', async () => {
    serve([WORSHIP], [ridesFor(WORSHIP, { bookings: [booking()] })]);
    await open(`/event/${WORSHIP.id}`);
    const line = await screen.findByText(
      'Ida: você vai com Marcos (confirmada) · Volta: ainda sem carona',
    );
    expect(line).toHaveProp(
      'accessibilityLabel',
      'Ida: você vai com Marcos (confirmada). Volta: ainda sem carona.',
    );
  });

  it.each([
    [
      { offers: [offer({ direction: 'to_event' })], requests: [request()] },
      'Ida: você oferece carona · Volta: você pediu carona, ainda sem motorista',
    ],
    [
      {
        bookings: [
          booking({ status: 'pending' }),
          booking({ status: 'pending', initiated_by: 'driver', direction: 'from_event' }),
        ],
      },
      'Ida: aguardando motorista · Volta: convite de Marcos',
    ],
    [
      {
        bookings: [
          booking({ counterpart: { first_name: null, tile: 1 } }),
          booking({
            status: 'pending',
            initiated_by: 'driver',
            direction: 'from_event',
            counterpart: { first_name: null, tile: 1 },
          }),
        ],
      },
      'Ida: você vai de carona (confirmada) · Volta: você recebeu um convite',
    ],
  ] satisfies [Partial<EventRides>, string][])(
    'has words for each status: %#',
    async (mine, text) => {
      serve([WORSHIP], [ridesFor(WORSHIP, mine)]);
      await open(`/event/${WORSHIP.id}`);
      expect(await screen.findByText(text)).toBeOnTheScreen();
    },
  );

  it('takes a cancelled event off the list too', async () => {
    serve([PRAYER, WORSHIP]);
    await open();
    await userEvent.press(await row(/^Culto de Domingo/));
    await heading('Culto de Domingo');
    server.use(
      http.get(url('/api/v1/events/:id'), () =>
        HttpResponse.json({ ...WORSHIP, is_active: false }),
      ),
    );
    const before = queryClient.getQueryState(getListEventsQueryKey())?.dataUpdatedAt;
    await act(() => queryClient.refetchQueries({ queryKey: getGetEventQueryKey(WORSHIP.id) }));
    expect(await screen.findByText('Cancelado')).toBeOnTheScreen();
    expect(queryClient.getQueryState(getListEventsQueryKey())?.dataUpdatedAt).toBe(before);
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    await row(/^Reunião de oração/);
    expect(screen.queryByRole('button', { name: /^Culto de Domingo/ })).toBeNull();
  });

  it('follows a newer list', async () => {
    queryClient.setQueryData(getGetEventQueryKey(WORSHIP.id), WORSHIP);
    serve([{ ...WORSHIP, starts_at: '2027-01-10T10:30:00-03:00' }]);
    await open();
    await userEvent.press(await row(/^Culto de Domingo, .* 10 e 30/));
    expect(await screen.findByText('10h30 às 11h30')).toBeOnTheScreen();
  });

  it('says nothing itself when the member lost the approval', async () => {
    server.use(http.get(url('/api/v1/events/:id'), () => problem(403, 'member-not-approved')));
    await open(`/event/${WORSHIP.id}`);
    expect(await screen.findByText('Carregando eventos')).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['ios', 'https://maps.apple.com/?daddr=-10.5,-20.25'],
    ['android', 'https://www.google.com/maps/dir/?api=1&destination=-10.5,-20.25'],
  ] as const)('opens the maps app of %s, and says when it cannot', async (os, address) => {
    const platform = jest.replaceProperty(Platform, 'OS', os);
    const openURL = jest.spyOn(Linking, 'openURL').mockRejectedValueOnce(new Error('no app'));
    serve([WORSHIP]);
    await open(`/event/${WORSHIP.id}`);
    const directions = await screen.findByRole('link', { name: 'Como chegar' });
    await userEvent.press(directions);
    expect(openURL).toHaveBeenLastCalledWith(address);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Não conseguimos abrir o mapa/);
    openURL.mockResolvedValue();
    await userEvent.press(directions);
    expect(screen.queryByRole('alert')).toBeNull();
    platform.restore();
  });

  it.each([
    ['cancelled', { is_active: false }, 'Cancelado', /^Este evento foi cancelado\. As caronas/],
    [
      'over',
      { starts_at: '2027-01-03T09:00:00-03:00', ends_at: '2027-01-03T11:00:00-03:00' },
      'Encerrado',
      /^Este evento já terminou\./,
    ],
  ])('says that it is %s, without my rides', async (_name, changes, word, help) => {
    const closed = { ...WORSHIP, ...changes };
    serve([closed], [ridesFor(closed, { bookings: [booking()] })]);
    await open(`/event/${WORSHIP.id}`);
    expect(await screen.findByText(word)).toBeOnTheScreen();
    expect(screen.getByText(help)).toBeOnTheScreen();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByText(/^Ida:/)).toBeNull();
  });

  it.each([
    ['an unknown id', `/event/${id(99)}`],
    ['something that is not an id', '/event/nope'],
  ])('explains a link with %s', async (_name, link) => {
    serve([WORSHIP]);
    await open(link);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Este evento não está mais disponível.',
    );
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeOnTheScreen();
  });

  it('offers another try when it cannot be loaded', async () => {
    server.use(http.get(url('/api/v1/events/:id'), () => problem(429)));
    await open(`/event/${WORSHIP.id}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Muitas tentativas seguidas/);
    serve([WORSHIP]);
    await userEvent.press(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
  });

  it('says what it loads', async () => {
    server.use(http.get(url('/api/v1/events/:id'), () => new Promise<never>(() => undefined)));
    await open(`/event/${WORSHIP.id}`);
    expect(await screen.findByText('Carregando eventos')).toBeOnTheScreen();
  });
});

function Queries({ children }: { children: React.ReactNode }) {
  const { QueryClientProvider } =
    jest.requireActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('the place for rides', () => {
  /** Like the offers of CS-017: a call that the API refuses once the event is closed. */
  function Offers({ event: of, onClosed }: EventRidesSlot) {
    const { error } = useQuery({
      queryKey: ['offers', of.id],
      queryFn: () => apiFetch(`/api/v1/events/${of.id}/offers/nearby`),
    });
    const refused = error instanceof ApiProblem && error.type === 'event-closed';
    useEffect(() => {
      if (refused) onClosed();
    });
    return <Text>{`caronas de ${of.title}`}</Text>;
  }
  const openWithOffers = () =>
    renderRouter(
      { 'event/[id]': () => <EventScreen rides={(slot) => <Offers {...slot} />} /> },
      { initialUrl: `/event/${WORSHIP.id}`, wrapper: Queries },
    );
  const nearby = url('/api/v1/events/:id/offers/nearby');

  it('is there while the event is open', async () => {
    serve([WORSHIP]);
    server.use(http.get(nearby, () => page([])));
    await openWithOffers();
    expect(await screen.findByText('caronas de Culto de Domingo')).toBeOnTheScreen();
  });

  it('goes away with an explanation when the API answers event-closed', async () => {
    serve([WORSHIP]);
    server.use(http.get(nearby, () => problem(409, 'event-closed')));
    await openWithOffers();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Este evento foi cancelado ou já terminou. Não dá mais para combinar caronas para ele.',
    );
    expect(screen.queryByText(/^caronas de/)).toBeNull();
  });

  it('gives way to the reason once the event says it', async () => {
    serve([WORSHIP]);
    server.use(
      http.get(nearby, () => {
        serve([{ ...WORSHIP, is_active: false }]);
        return problem(409, 'event-closed');
      }),
    );
    await openWithOffers();
    expect(await screen.findByText('Cancelado')).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/^caronas de/)).toBeNull();
  });
});

describe('without a connection', () => {
  const LOADED = new Date('2027-01-05T09:32:00-03:00').getTime();

  /** What an earlier start of the app left on the device. */
  async function keep(seed: (client: QueryClient) => void) {
    const client = new QueryClient();
    seed(client);
    await persistQueryClientSave({ queryClient: client, ...persistOptionsFor(MEMBER_ID) });
    client.clear();
    expect(await AsyncStorage.getAllKeys()).toHaveLength(1);
  }
  const keepList = () =>
    keep((client) =>
      client.setQueryData(
        getListEventsQueryKey(),
        { items: [PRAYER, WORSHIP], next_cursor: null },
        { updatedAt: LOADED },
      ),
    );

  beforeEach(async () => {
    await saveTokens({ access: 'a', refresh: 'r' });
    server.use(meHandler('approved'));
    onlineManager.setOnline(false);
  });

  it('shows the kept list and its time, and each event of it', async () => {
    await keepList();
    await open();
    await userEvent.press(await row(/^Culto de Domingo/));
    // Never opened before: it comes from the list.
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
    const said = 'Sem conexão. Mostrando informações de 9h32.';
    expect(screen.getByRole('alert')).toHaveTextContent(said);
    expect(screen.getByText('Conecte-se para ver como chegar.')).toBeOnTheScreen();
    expect(screen.getByText('Conecte-se para ver suas caronas.')).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Como chegar' })).toBeNull();
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    await row(/^Reunião de oração/);
    expect(screen.getByRole('alert')).toHaveTextContent(said);
  });

  it('shows an event of the kept list that a link opens', async () => {
    await keepList();
    await open(`/event/${WORSHIP.id}`);
    expect(await heading('Culto de Domingo')).toBeOnTheScreen();
    expect(screen.getByRole('alert')).toHaveTextContent(/informações de 9h32\.$/);
  });

  it('has directions again as soon as there is a connection, however new the copy is', async () => {
    await keep((client) => client.setQueryData(getGetEventQueryKey(WORSHIP.id), WORSHIP));
    serve([WORSHIP]);
    onlineManager.setOnline(true);
    await open(`/event/${WORSHIP.id}`);
    expect(await screen.findByRole('link', { name: 'Como chegar' })).toBeOnTheScreen();
  });

  it('says how old the copy is when the API cannot be reached either', async () => {
    await keepList();
    server.use(http.get(url('/api/v1/events/:id'), () => HttpResponse.error()));
    onlineManager.setOnline(true);
    await open(`/event/${WORSHIP.id}`);
    // While it is tried again: how old it is, but no error yet.
    expect(await screen.findByText('Mostrando informações de 9h32.')).toBeOnTheScreen();
    expect(screen.getByText('Conecte-se para ver como chegar.')).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();

    server.use(http.get(url('/api/v1/events/:id'), () => problem(500)));
    const sentence = 'O serviço está com instabilidade. Tente de novo em alguns minutos.';
    expect(await screen.findByRole('alert', {}, { timeout: 4000 })).toHaveTextContent(sentence);
    expect(screen.getByText('Mostrando informações de 9h32.')).toBeOnTheScreen();
    // The same answer again: the sentence does not change, so it is read out again.
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    await userEvent.press(screen.getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(announce).toHaveBeenCalledWith(sentence));
  });

  it('forgets a failure once the list brought the event', async () => {
    await keepList();
    server.use(http.get(url('/api/v1/events/:id'), () => problem(500)));
    onlineManager.setOnline(true);
    await open(`/event/${WORSHIP.id}`);
    await screen.findByRole('alert');
    server.use(http.get(url('/api/v1/events'), () => page([WORSHIP])));
    await userEvent.press(screen.getByRole('button', { name: 'Voltar' }));
    await heading('Eventos');
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await userEvent.press(await row(/^Culto de Domingo/));
    expect(await screen.findByRole('link', { name: 'Como chegar' })).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/^Mostrando informações/)).toBeNull();
  });

  it.each(['/events', `/event/${WORSHIP.id}`])(
    'says so when nothing was kept: %s',
    async (path) => {
      await open(path);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(
        'Sem conexão. Assim que a internet voltar, os eventos aparecem aqui.',
      );
      serve([WORSHIP]);
      await online(true);
      expect((await screen.findAllByText('Culto de Domingo')).length).toBeGreaterThan(0);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );
});

describe.each([
  [2, 390],
  [2, 320],
])('at text size %f on a %i dp screen', (fontScale, width) => {
  const LONG = 'Encontro de famílias e aniversário da congregação';
  const long = { ...WORSHIP, title: LONG, venue_name: 'Igreja Exemplo do Jardim das Palmeiras' };

  it.each([
    ['the list', '/events', long],
    ['an event', `/event/${WORSHIP.id}`, long],
    ['a cancelled event', `/event/${WORSHIP.id}`, { ...long, is_active: false }],
  ])('never cuts the text of %s', async (_name, path, shown) => {
    serve([shown], [ridesFor(shown, { bookings: [booking()] })]);
    await open(path);
    setFontScale(fontScale, width);
    expect((await screen.findAllByText(LONG)).length).toBeGreaterThan(0);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    // From the scrolling part on: the navigator around it has the size of the screen.
    const [tree] = nodesOf(screen.toJSON()).filter(({ type }) => type === 'RCTScrollView');
    if (!tree) throw new Error('nothing scrolls');
    expect(cutTexts(tree as never, ICON_MAX_SCALE)).toEqual([]);
    expect(smallTargets(tree as never)).toEqual([]);
  });

  it.each([
    ['empty', '/events', () => serve([]), /^Nenhum evento/],
    [
      'failed',
      '/events',
      () => server.use(http.get(url('/api/v1/events'), () => problem(500))),
      /^O serviço/,
    ],
    ['offline', `/event/${WORSHIP.id}`, () => onlineManager.setOnline(false), /^Sem conexão/],
  ])('never cuts the text when it is %s', async (_name, path, prepare, text) => {
    prepare();
    await open(path);
    setFontScale(fontScale, width);
    expect(await screen.findByText(text)).toBeOnTheScreen();
    const [tree] = nodesOf(screen.toJSON()).filter(({ type }) => type === 'RCTScrollView');
    expect(cutTexts(tree as never, ICON_MAX_SCALE)).toEqual([]);
    expect(smallTargets(tree as never)).toEqual([]);
  });
});
