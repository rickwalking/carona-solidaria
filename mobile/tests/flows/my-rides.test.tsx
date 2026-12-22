import AsyncStorage from '@react-native-async-storage/async-storage';
import { focusManager } from '@tanstack/react-query';
import { persistQueryClientSave } from '@tanstack/react-query-persist-client';
import { act, screen, userEvent } from '@testing-library/react-native';
import { router } from 'expo-router';
import { http, HttpResponse } from 'msw';
import { Linking } from 'react-native';

import { getListMyRidesQueryKey, getRevealBookingQueryKey } from '@/api/generated/endpoints';
import type { BookingRead, EventRides } from '@/api/generated/model';
import { queryClient } from '@/lib/query/client';
import { persistOptionsFor } from '@/lib/query/persistence';
import { signOut } from '@/lib/session/sign-out';

import {
  appIs,
  asPassenger,
  button,
  drawn,
  expectRoomForLargeText,
  heading,
  later,
  online,
  open,
  press,
  REVEAL,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, event, id, offer, request, ridesFor } from '../support/rides';
import { CONFIG, configHandler, MEMBER_ID, problem, server, url } from '../support/server';

const phone = asPassenger();
const MINUTE = 60_000;
const NUMBER = REVEAL.phone.slice(1);

const PRAYER = event(2, '2027-01-06', {
  title: 'Reunião de oração',
  starts_at: '2027-01-06T19:30:00-03:00',
  ends_at: '2027-01-06T21:00:00-03:00',
});
const COFFEE = event(3, '2027-01-16', { title: 'Café das famílias' });
const DEPARTS = '2027-01-06T18:45:00-03:00';
const RIDE = booking({
  id: id(80),
  event_id: PRAYER.id,
  departure_at: DEPARTS,
  counterpart: { first_name: 'Ana', tile: 12 },
});
const INVITED = booking({
  id: id(81),
  event_id: PRAYER.id,
  direction: 'from_event',
  departure_at: PRAYER.ends_at,
  status: 'pending',
  initiated_by: 'driver',
  counterpart: { first_name: 'Paulo', tile: 66 },
});
const ASKS = booking({
  id: id(82),
  role: 'driver',
  status: 'pending',
  counterpart: { first_name: 'José', tile: 21 },
});
const MINE = offer({ seats_total: 4, seats_taken: 1, bookings: [ASKS] });
const REQUEST = request({ id: id(83), event_id: COFFEE.id });

const ALL = () => [
  ridesFor(COFFEE, { requests: [REQUEST] }),
  ridesFor(WORSHIP, { offers: [MINE] }),
  ridesFor(PRAYER, { bookings: [RIDE, INVITED] }),
];
const have = (...rides: EventRides[]) => {
  phone.api.rides = rides;
  phone.api.bookings = rides.flatMap(({ bookings }) => bookings);
};
const haveRide = (changes: Partial<BookingRead> = {}) =>
  have(ridesFor(PRAYER, { bookings: [{ ...RIDE, ...changes }] }));
const tab = (name: string | RegExp) => screen.findByRole('tab', { name });
const goTo = async (name: string | RegExp) => userEvent.press(await tab(name));
const labels = () =>
  screen.getAllByRole('button').map(({ props }) => props.accessibilityLabel as string);
const past = async () => userEvent.press(await screen.findByRole('radio', { name: /^Anteriores/ }));

beforeEach(() => {
  server.use(
    http.get(url('/api/v1/events/:id'), ({ params }) => {
      const found = [WORSHIP, PRAYER, COFFEE].find((one) => one.id === params.id);
      return found ? HttpResponse.json(found) : problem(404, 'event-not-found');
    }),
  );
  focusManager.setFocused(true);
});
afterEach(() => focusManager.setFocused(undefined));

describe('Próximas', () => {
  it('shows my rides by event, with what I have to answer first', async () => {
    have(...ALL());
    await open('/my-rides');
    await heading('Reunião de oração');
    expect(screen.getAllByRole('header').map(({ props }) => props.children as unknown)).toEqual([
      'Minhas caronas',
      'Reunião de oração',
      'Culto de Domingo',
      'Café das famílias',
    ]);
    expect(labels()).toEqual([
      'Convite de Paulo, volta, Responder.',
      'Você vai com Ana, ida, Confirmada.',
      'Você oferece, ida e volta, 1 de 4 lugares ocupados, 1 pedido para responder.',
      'Seu pedido, ida e volta, Aguardando motorista.',
    ]);
    expect(screen.getByText('qua., 6 de jan. · 19h30')).toBeOnTheScreen();
    expect(screen.getByLabelText('quarta-feira, 6 de janeiro, 19 e 30.')).toBeOnTheScreen();
  });

  it.each([
    [/^Convite de Paulo/, `/booking/${INVITED.id}`],
    [/^Você vai com Ana/, `/booking/${RIDE.id}`],
    [/^Você oferece/, `/offer/${MINE.id}/manage`],
    [/^Seu pedido/, `/request/${REQUEST.id}`],
  ])('opens where it is answered: %s', async (name, path) => {
    have(...ALL());
    const view = await open('/my-rides');
    await press(name);
    expect(view.getPathname()).toBe(path);
    await settle();
    expect(phone.api.calls).toEqual([]);
  });

  it('is empty with the way to the events and a text of the church', async () => {
    await open('/my-rides');
    expect(await screen.findByText(/^Você ainda não tem caronas marcadas\./)).toBeOnTheScreen();
    expect(await screen.findByText(/^Texto [12]$/)).toBeOnTheScreen();
    await press('Ver eventos');
    expect(await tab('Eventos')).toBeSelected();
  });

  it('is empty without a text when the church has none', async () => {
    const devotional = CONFIG.devotional.filter(({ placement }) => placement !== 'empty_state');
    server.use(configHandler({ devotional }, '"2"'));
    await open('/my-rides');
    await screen.findByText(/^Você ainda não tem caronas marcadas\./);
    await settle();
    expect(screen.queryByText(/^Texto/)).toBeNull();
  });

  it('says when it could not be loaded, and tries again', async () => {
    server.use(http.get(url('/api/v1/me/rides'), () => problem(500), { once: true }));
    server.use(http.get(url('/api/v1/me/rides'), () => problem(500), { once: true }));
    await open('/my-rides');
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    haveRide();
    await press('Tentar de novo');
    expect(await button(/^Você vai com Ana/)).toBeOnTheScreen();
  });

  it('keeps a way back after the event, and leads to it until its contact ends', async () => {
    jest.setSystemTime(new Date('2027-01-06T22:58:00-03:00'));
    haveRide({ direction: 'from_event', departure_at: PRAYER.ends_at });
    await open('/my-rides');
    expect(await button('Você vai com Ana, volta, Confirmada.')).toBeOnTheScreen();
    jest.setSystemTime(new Date('2027-01-06T23:00:30-03:00'));
    await later(MINUTE);
    expect(await screen.findByText(/^Você ainda não tem caronas marcadas\./)).toBeOnTheScreen();
    await past();
    expect(await button('Reserva com Ana, volta, Concluída.')).toBeOnTheScreen();
  });

  it('loads again when I come back to the tab', async () => {
    await open('/my-rides');
    await screen.findByText(/^Você ainda não tem/);
    await goTo('Eventos');
    haveRide();
    await later(MINUTE);
    await goTo(/^Minhas caronas/);
    expect(await button(/^Você vai com Ana/)).toBeOnTheScreen();
  });
});

describe('Anteriores', () => {
  const DONE = event(4, '2026-12-13');
  const OFF = event(5, '2026-12-20', { title: 'Batismo', is_active: false });

  it('shows the history to look at, the latest first', async () => {
    have(
      ridesFor(DONE, {
        offers: [offer({ status: 'completed', seats_taken: 2, bookings: [] })],
        requests: [request({ status: 'open' }), request({ id: id(90), status: 'cancelled' })],
        bookings: [booking({ status: 'completed', departure_at: '2026-12-13T12:00:00-03:00' })],
      }),
      ridesFor(OFF, { offers: [offer({ id: id(91), status: 'cancelled' })] }),
      ridesFor(WORSHIP, { bookings: [booking({ id: id(92), status: 'declined' }), RIDE] }),
    );
    await open('/my-rides');
    await past();
    await heading('Batismo');
    expect(screen.getAllByRole('header').map(({ props }) => props.children as unknown)).toEqual([
      'Minhas caronas',
      'Culto de Domingo',
      'Batismo',
      'Culto de Domingo',
    ]);
    // Only a booking still has a page. An offer can be repeated.
    expect(labels()).toEqual([
      'Reserva com Marcos, ida, Recusado pelo motorista.',
      'Repetir esta oferta: Batismo, domingo, 20 de dezembro',
      'Reserva com Marcos, ida, Concluída.',
      'Repetir esta oferta: Culto de Domingo, domingo, 13 de dezembro',
    ]);
    for (const label of [
      'Minha oferta de carona, ida e volta, Oferta cancelada.',
      'Minha oferta de carona, ida e volta, 2 de 3 lugares ocupados.',
      'Seu pedido, ida e volta, Ficou sem motorista.',
      'Seu pedido, ida e volta, Cancelado.',
    ]) {
      expect(screen.getByLabelText(label)).toBeOnTheScreen();
    }
    expect(screen.getByText('dom., 20 de dez. · 9h · Cancelado')).toBeOnTheScreen();
    await press(/Concluída/);
    expect(await screen.findByText('Carona concluída.')).toBeOnTheScreen();
  });

  it('says that there is none', async () => {
    await open('/my-rides');
    await past();
    expect(await screen.findByText(/^Nenhuma carona anterior\./)).toBeOnTheScreen();
  });

  it('is not kept on the device', async () => {
    await online(false);
    await open('/my-rides');
    await past();
    expect(await screen.findByText('Conecte-se para ver suas caronas.')).toBeOnTheScreen();
  });
});

describe('the badge of the tab', () => {
  it('counts requests on my offers and invitations, in words too', async () => {
    have(...ALL());
    await open('/my-rides');
    expect(await tab('Minhas caronas, 2 para responder')).toBeSelected();
    have(ridesFor(PRAYER, { bookings: [INVITED] }));
    await online(false);
    await online(true);
    expect(await tab('Minhas caronas, 1 para responder')).toBeOnTheScreen();
    have();
    await online(false);
    await online(true);
    expect(await tab('Minhas caronas')).toBeOnTheScreen();
  });
});

describe('without a connection', () => {
  /** The app was used, closed, and is opened again. */
  const restart = async () => {
    await persistQueryClientSave({ queryClient, ...persistOptionsFor(MEMBER_ID) });
    const stored = (await AsyncStorage.getItem('query-cache.v1')) ?? '';
    await screen.unmount();
    queryClient.clear();
    await AsyncStorage.setItem('query-cache.v1', stored);
    return stored;
  };

  it('shows what was kept, and asks for no answer', async () => {
    have(...ALL());
    await open('/my-rides');
    await button(/^Você oferece/);
    const stored = await restart();
    expect(stored).not.toMatch(/José|Gol prata|_point|phone/);
    await online(false);
    await open('/my-rides');
    expect(await button('Convite de Paulo, volta, Aguardando sua resposta.')).toBeOnTheScreen();
    expect(screen.getByText('Sem conexão. Mostrando informações de 12h.')).toBeOnTheScreen();
    expect(await button(/^Você vai com Ana/)).toBeOnTheScreen();
    expect(await tab('Minhas caronas, 2 para responder')).toBeOnTheScreen();
    expect(texts()).not.toContain('Responder');
  });

  it('never opens a page with half of an offer or of a request', async () => {
    have(...ALL());
    await open('/my-rides');
    await button(/^Você oferece/);
    await restart();
    await online(false);
    await open('/my-rides');
    await press(/^Você oferece/);
    expect(await screen.findByText('Conecte-se para ver esta oferta.')).toBeOnTheScreen();
    await press('Voltar');
    await press(/^Seu pedido/);
    expect(await screen.findByText('Conecte-se para ver suas caronas.')).toBeOnTheScreen();
    await online(true);
    expect(await button('Cancelar pedido')).toBeOnTheScreen();
  });

  it('loads what was kept again as soon as it can', async () => {
    haveRide();
    await open('/my-rides');
    await button(/^Você vai com Ana/);
    await restart();
    haveRide({ status: 'cancelled_by_driver' });
    await open('/my-rides');
    expect(await screen.findByText(/^Você ainda não tem/)).toBeOnTheScreen();
  });

  it('does not take an empty list that was kept for an answer', async () => {
    await open('/my-rides');
    await screen.findByText(/^Você ainda não tem/);
    await restart();
    await online(false);
    await open(`/request/${REQUEST.id}`);
    expect(await screen.findByText('Conecte-se para ver suas caronas.')).toBeOnTheScreen();
  });

  it('leaves what was kept as it is when I cancel before my rides are loaded', async () => {
    const passenger = { ...ASKS, status: 'accepted' as const };
    have(ridesFor(WORSHIP, { offers: [{ ...MINE, bookings: [passenger] }] }));
    phone.api.bookings = [passenger];
    await open('/my-rides');
    await button(/^Você oferece/);
    await restart();
    server.use(http.get(url('/api/v1/me/rides'), () => problem(500)));
    phone.api.on('post', '/api/v1/bookings/:id/cancel', () => {
      const cancelled = { ...passenger, status: 'cancelled_by_driver' as const };
      phone.api.bookings = [cancelled];
      return cancelled;
    });
    const view = await open('/my-rides');
    await button(/1 de 4 lugares ocupados/);
    await act(async () => router.push(`/booking/${passenger.id}`));
    await press('Cancelar reserva');
    await press('Cancelar reserva');
    await screen.findByText('Cancelado por você');
    await press('Voltar');
    expect(view.getPathname()).toBe('/my-rides');
    expect(await button(/1 de 4 lugares ocupados/)).toBeOnTheScreen();
  });

  it('says so when nothing was kept', async () => {
    await online(false);
    await open('/my-rides');
    expect(
      await screen.findByText(
        'Sem conexão. Assim que a internet voltar, suas caronas aparecem aqui.',
      ),
    ).toBeOnTheScreen();
  });
});

describe('the next ride', () => {
  const link = (name: RegExp) => screen.findByRole('link', { name });
  const contact = () => queryClient.getQueryData(getRevealBookingQueryKey(RIDE.id));
  /** On no screen, and nowhere in the memory of the queries. */
  const expectNoContact = () => {
    expect(screen.queryByRole('link', { name: /^(Ligar|WhatsApp)/ })).toBeNull();
    const all = queryClient.getQueryCache().getAll();
    expect(JSON.stringify(all.map(({ state }) => state.data ?? null))).not.toContain(NUMBER);
  };

  it('is the confirmed one, with the ways to reach the driver', async () => {
    const go = jest.spyOn(Linking, 'openURL').mockResolvedValue();
    have(...ALL());
    await open('/events');
    await screen.findByText('Sua próxima carona');
    const words = texts();
    expect(words.slice(0, 7)).toEqual([
      'Eventos',
      'Sua próxima carona',
      'Confirmada',
      'Você vai com',
      'Ana',
      'Reunião de oração',
      'Quarta, 6 de jan. · 19h30',
    ]);
    await userEvent.press(await link(/^Ligar: Marcos Andrade/));
    await userEvent.press(await link(/^WhatsApp: Marcos Andrade/));
    expect(go.mock.calls).toEqual([['tel:+5511987654321'], ['https://wa.me/5511987654321']]);
    go.mockRejectedValueOnce(new Error('no app'));
    await userEvent.press(await link(/^Ligar/));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Não conseguimos abrir\./);
    await press('Ver detalhes');
    expect(await screen.findByText('Seu motorista')).toBeOnTheScreen();
  });

  it.each<[string, EventRides, string[], string]>([
    [
      'a request for a seat',
      ridesFor(PRAYER, { bookings: [{ ...RIDE, status: 'pending' }] }),
      ['Aguardando motorista'],
      `/booking/${RIDE.id}`,
    ],
    [
      'an invitation',
      ridesFor(PRAYER, { bookings: [INVITED] }),
      ['Convite de Paulo', 'Aguardando sua resposta'],
      `/booking/${INVITED.id}`,
    ],
    [
      'my offer with a request',
      ridesFor(WORSHIP, { offers: [MINE] }),
      ['Você oferece 4 lugares', '1 pedido para responder'],
      `/offer/${MINE.id}/manage`,
    ],
    [
      'my offer',
      ridesFor(WORSHIP, { offers: [{ ...MINE, bookings: [] }] }),
      ['Você oferece 4 lugares', '1 de 4 lugares ocupados'],
      `/offer/${MINE.id}/manage`,
    ],
    [
      'an open request',
      ridesFor(COFFEE, { requests: [REQUEST] }),
      ['Você pediu carona', 'Ainda sem motorista'],
      `/request/${REQUEST.id}`,
    ],
  ])('can be %s, without a contact', async (_name, rides, words, path) => {
    have(rides);
    const view = await open('/events');
    for (const text of words) expect(await screen.findByText(text)).toBeOnTheScreen();
    await settle();
    expect(phone.api.reveals).toBe(0);
    expectNoContact();
    await press('Ver detalhes');
    expect(view.getPathname()).toBe(path);
  });

  it('is not there when I have none', async () => {
    await open('/events');
    await button(/^Culto de Domingo/);
    expect(screen.queryByText('Sua próxima carona')).toBeNull();
  });

  it('hides the contact without a connection, and says why', async () => {
    haveRide();
    await open('/events');
    await link(/^Ligar/);
    await online(false);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Conecte-se para ver o contato.')).toBeOnTheScreen();
    expect(screen.getByText('Confirmada')).toBeOnTheScreen();
  });

  it('shows no contact that the API hides', async () => {
    haveRide();
    server.use(http.get(url('/api/v1/bookings/:id/reveal'), () => problem(404)));
    await open('/events');
    await screen.findByText('Confirmada');
    await settle();
    expectNoContact();
  });

  describe('forgets the contact', () => {
    it('when I cancel', async () => {
      haveRide();
      phone.api.on('post', '/api/v1/bookings/:id/cancel', () => {
        haveRide({ status: 'cancelled_by_passenger' });
        return phone.api.bookings[0] as BookingRead;
      });
      await open('/events');
      await link(/^Ligar/);
      await press('Ver detalhes');
      await press('Cancelar reserva');
      await press('Cancelar reserva');
      await screen.findByText('Cancelado por você');
      await settle();
      expectNoContact();
      await press('Voltar');
      await button(/^Culto de Domingo/);
      await settle();
      expect(screen.queryByText('Sua próxima carona')).toBeNull();
      expectNoContact();
    });

    it('when the driver cancelled, even if another ride takes its place', async () => {
      haveRide();
      await open('/events');
      await link(/^Ligar/);
      have(
        ridesFor(PRAYER, { bookings: [{ ...RIDE, status: 'cancelled_by_driver' }] }),
        ridesFor(WORSHIP, { offers: [MINE] }),
      );
      await online(false);
      await online(true);
      expect(await screen.findByText('Você oferece 4 lugares')).toBeOnTheScreen();
      await settle();
      expectNoContact();
    });

    it.each([
      ['to_event', '20:58', '21:00'],
      ['from_event', '22:58', '23:00'],
    ] as const)('at the end of its time: %s', async (direction, before, end) => {
      jest.setSystemTime(new Date(`2027-01-06T${before}:00-03:00`));
      haveRide({ direction });
      await open('/events');
      await link(/^Ligar/);
      jest.setSystemTime(new Date(`2027-01-06T${end}:30-03:00`));
      await later(MINUTE);
      await settle();
      expect(screen.queryByText('Sua próxima carona')).toBeNull();
      expectNoContact();
    });

    it('when I sign out', async () => {
      haveRide();
      await open('/events');
      await link(/^Ligar/);
      await act(() => signOut('user'));
      await settle();
      expectNoContact();
    });

    it('after 5 minutes in the background, and reads it again at the return', async () => {
      haveRide();
      await open('/events');
      await link(/^Ligar/);
      await appIs('background');
      await later(4 * MINUTE);
      expect(contact()).toBeDefined();
      await later(MINUTE);
      expectNoContact();
      expect(phone.api.reveals).toBe(1);
      await appIs('active');
      expect(await link(/^Ligar/)).toBeOnTheScreen();
      expect(phone.api.reveals).toBe(2);
    });

    it.each([
      ['another tab', () => goTo('Perfil'), () => goTo('Eventos')],
      ['a page above it', () => press(/^Culto de Domingo/), () => press('Voltar')],
    ])('2 minutes after it was left for %s', async (_name, leave, comeBack) => {
      haveRide();
      await open('/events');
      await link(/^Ligar/);
      await leave();
      await later(2 * MINUTE + 1000);
      expect(contact()).toBeUndefined();
      expectNoContact();
      await comeBack();
      expect(await link(/^Ligar/)).toBeOnTheScreen();
      expect(phone.api.reveals).toBe(2);
    });
  });

  it('does not take the contact from the page of the booking when the event ends', async () => {
    jest.setSystemTime(new Date('2027-01-06T20:59:30-03:00'));
    haveRide({ direction: 'round_trip' });
    await open('/events');
    await press('Ver detalhes');
    await screen.findByText(REVEAL.name);
    jest.setSystemTime(new Date('2027-01-06T21:00:30-03:00'));
    await later(MINUTE);
    await act(() => queryClient.invalidateQueries({ queryKey: getListMyRidesQueryKey() }));
    await settle();
    expect(screen.getByText(REVEAL.name)).toBeOnTheScreen();
  });
});

/** The system's pull to refresh, on the screen on top. */
const pull = () =>
  act(async () => {
    const list = drawn('RCTScrollView').at(-1);
    (list?.props.refreshControl as { props: { onRefresh: () => void } }).props.onRefresh();
  });

describe('when the event ends while the app is open', () => {
  const end = async () => {
    jest.setSystemTime(new Date('2027-01-06T20:55:00-03:00'));
    haveRide({ direction: 'round_trip' });
    await open('/events');
    await screen.findByRole('link', { name: /^Ligar/ });
    jest.setSystemTime(new Date('2027-01-06T21:05:00-03:00'));
  };

  it('keeps the way back and its contact after a pull to refresh', async () => {
    await end();
    await pull();
    await settle();
    expect(screen.getByText('Sua próxima carona')).toBeOnTheScreen();
    expect(screen.getByRole('link', { name: /^Ligar/ })).toBeOnTheScreen();
    expect(phone.api.reveals).toBe(1);
    // The past list has it by now, and says so when it changes.
    haveRide({ direction: 'round_trip', status: 'cancelled_by_driver' });
    await pull();
    await settle();
    expect(screen.queryByText('Sua próxima carona')).toBeNull();
    expect(queryClient.getQueryData(getRevealBookingQueryKey(RIDE.id))).toBeUndefined();
  });

  it('keeps them too when the past cannot be loaded, and says that something failed', async () => {
    await end();
    server.use(
      http.get(url('/api/v1/me/rides'), ({ request: sent }) =>
        new URL(sent.url).searchParams.get('past') === 'true'
          ? problem(500)
          : HttpResponse.json({ items: [], next_cursor: null }),
      ),
    );
    await pull();
    await settle();
    expect(screen.getByRole('link', { name: /^Ligar/ })).toBeOnTheScreen();
    expect(phone.api.reveals).toBe(1);
    expect(await button('Tentar de novo')).toBeOnTheScreen();
  });
});

describe.each([390, 320])('with large text on a %i dp screen', (width) => {
  it.each(['/my-rides', '/events'])('has room on %s', async (path) => {
    have(...ALL());
    await open(path);
    await screen.findAllByText('Confirmada');
    await settle();
    await expectRoomForLargeText(width);
  });

  it('has room for the past', async () => {
    have(ridesFor(event(4, '2026-12-13'), { offers: [offer()], bookings: [RIDE] }));
    await open('/my-rides');
    await past();
    await button(/^Reserva com Ana/);
    await expectRoomForLargeText(width);
  });
});
