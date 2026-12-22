import AsyncStorage from '@react-native-async-storage/async-storage';
import { logEvent } from '@react-native-firebase/analytics';
import { focusManager } from '@tanstack/react-query';
import { persistQueryClientSave } from '@tanstack/react-query-persist-client';
import * as Sentry from '@sentry/react-native';
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { http, HttpResponse } from 'msw';
import { Linking } from 'react-native';

import { getRevealBookingQueryKey } from '@/api/generated/endpoints';
import type { BookingRead, OfferRead } from '@/api/generated/model';
import { getEnv } from '@/lib/config/env';
import { queryClient } from '@/lib/query/client';
import { persistOptionsFor } from '@/lib/query/persistence';
import { signOut } from '@/lib/session/sign-out';

import {
  appIs,
  asPassenger,
  button,
  drawn,
  EXACT,
  expectRoomForLargeText,
  heading,
  held,
  later,
  measured,
  MEETING,
  moveMapTo,
  online,
  open,
  press,
  REVEAL_TO_DRIVER,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, id, offer, ridesFor } from '../support/rides';
import { MEMBER_ID, problem, server, url } from '../support/server';

const phone = asPassenger();
const MINE = offer({ seats_total: 4 });
const PAGE = `/offer/${MINE.id}/manage`;
const NUMBER = '(11) 91234-5678';
const MINUTE = 60_000;

const JOSE = booking({
  id: id(80),
  role: 'driver',
  status: 'pending',
  seats: 3,
  accompanying_minors: 2,
  direction: 'round_trip',
  counterpart: { first_name: 'José', tile: 21 },
  pickup_area_point: { lat: -10.501874, lng: -20.26879 },
});
const LUCIA = booking({
  id: id(81),
  role: 'driver',
  direction: 'round_trip',
  counterpart: { first_name: 'Lúcia', tile: 9 },
});

const have = (bookings: BookingRead[], changes: Partial<OfferRead> = {}) => {
  const seats_taken = bookings
    .filter(({ status }) => status === 'accepted')
    .reduce((sum, { seats }) => sum + seats, 0);
  phone.api.bookings = bookings;
  phone.api.rides = [
    ridesFor(WORSHIP, { offers: [{ ...MINE, bookings, seats_taken, ...changes }] }),
  ];
};
const answers = (what: 'accept' | 'decline' | 'cancel', status: BookingRead['status']) =>
  phone.api.on('post', `/api/v1/bookings/:id/${what}`, ({ path }) => {
    const all = phone.api.bookings.map((one) => (path.includes(one.id) ? { ...one, status } : one));
    have(all);
    return all.find(({ id: one }) => path.includes(one)) as BookingRead;
  });
const confirmed = async () => screen.findByText(NUMBER);
const contact = () => queryClient.getQueryData(getRevealBookingQueryKey(LUCIA.id));

/** Not on screen, and nowhere in the memory of the queries and changes. */
const expectNoContact = () => {
  expect(screen.queryByText(NUMBER)).toBeNull();
  const tree = JSON.stringify([
    texts(),
    ...['GoogleMap', 'MapMarker', 'MapCircle']
      .flatMap(drawn)
      .map(({ props }) => [props.region, props.coordinate, props.center]),
  ]);
  const memory = JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map(({ state }) => state.data ?? null),
    queryClient
      .getMutationCache()
      .getAll()
      .map(({ state }) => state),
  ]);
  for (const kept of [tree, memory]) {
    expect(kept).not.toContain('91234');
    expect(kept).not.toContain(String(MEETING.lat));
    expect(kept).not.toContain(String(MEETING.lng));
  }
};

beforeEach(() => {
  phone.api.reveal = REVEAL_TO_DRIVER;
  Object.assign(getEnv(), { mapsEnabled: true });
  focusManager.setFocused(true);
});
afterEach(() => {
  Object.assign(getEnv(), { mapsEnabled: false });
  focusManager.setFocused(undefined);
});

it('goes from the offer to a request, the contact, and nothing after the cancellation', async () => {
  phone.api.on('post', '/api/v1/events/:id/offers', () => {
    have([]);
    return HttpResponse.json(MINE, { status: 201 });
  });
  await open(`/event/${WORSHIP.id}`);
  await press('Ofereço carona');
  await button('Oferecer carona');
  await userEvent.type(screen.getByLabelText('Carro (modelo e cor)'), 'Gol prata');
  await press('Oferecer carona');
  await screen.findByText(/^Sua oferta está no ar\. /);
  expect(screen.getByText(/^Nenhum pedido por enquanto\. /)).toBeOnTheScreen();

  // José asks for a seat meanwhile.
  have([JOSE]);
  await act(async () => queryClient.invalidateQueries());
  await heading('Pedidos para responder');
  expect(screen.getByText('1 adulto + 2 crianças')).toBeOnTheScreen();
  expect(screen.getByText('Ida e volta · a ~2 km de você')).toBeOnTheScreen();
  expectNoContact();
  expect(phone.api.reveals).toBe(0);
  const read = texts();
  expect(read[read.indexOf('Aceitar') - 1]).toBe(
    'Ao aceitar, vocês dois verão o telefone um do outro.',
  );

  answers('accept', 'accepted');
  await press('Aceitar: José');
  await confirmed();
  await heading('Confirmados');
  expect(screen.getByText('3 de 4 lugares ocupados')).toBeOnTheScreen();
  const [pin] = drawn('MapMarker');
  expect(pin?.props.coordinate).toEqual({ latitude: MEETING.lat, longitude: MEETING.lng });

  answers('cancel', 'cancelled_by_driver');
  await press('Cancelar esta reserva: José');
  await press('Cancelar esta reserva: José');
  await waitFor(() => expect(screen.queryByText(NUMBER)).toBeNull());
  await settle();
  expectNoContact();
  expect(drawn('MapMarker')).toEqual([]);
  expect(phone.api.reveals).toBe(1);
  expect(phone.api.calls.map(({ path }) => path.split('/').at(-1))).toEqual([
    'offers',
    'accept',
    'cancel',
  ]);
});

describe('answering', () => {
  it('declines without any contact', async () => {
    have([JOSE]);
    answers('decline', 'declined');
    await open(PAGE);
    await press('Recusar: José');
    expect(await screen.findByText(/^Nenhum pedido por enquanto\. /)).toBeOnTheScreen();
    expect(phone.api.reveals).toBe(0);
  });

  it('accepts once for a double tap', async () => {
    const answer = held();
    have([JOSE]);
    phone.api.on('post', '/api/v1/bookings/:id/accept', async () => {
      await answer.wait;
      have([{ ...JOSE, status: 'accepted' }]);
      return { ...JOSE, status: 'accepted' };
    });
    await open(PAGE);
    const accept = await button('Aceitar: José');
    const { onClick } = accept.props as { onClick: (event: object) => void };
    await act(async () => {
      onClick({ nativeEvent: {}, persist: () => undefined });
      onClick({ nativeEvent: {}, persist: () => undefined });
    });
    // No second answer while the first one is on its way.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Recusar: José' })).toBeNull());
    await answer.release();
    await confirmed();
    expect(phone.api.calls).toHaveLength(1);
    expect(phone.api.calls[0]?.key).toMatch(/^[\da-f-]{36}$/);
  });

  it('repeats the same answer after a lost one', async () => {
    have([JOSE]);
    phone.api.on('post', '/api/v1/bookings/:id/accept', () => {
      if (phone.api.calls.length === 1) return HttpResponse.error();
      have([{ ...JOSE, status: 'accepted' }]);
      return { ...JOSE, status: 'accepted' };
    });
    await open(PAGE);
    await press('Aceitar: José');
    await screen.findByRole('alert');
    await press('Aceitar: José');
    await confirmed();
    expect(phone.api.calls[1]).toEqual(phone.api.calls[0]);
  });

  it('says that the car is full, next to the request', async () => {
    have([JOSE]);
    phone.api.on('post', '/api/v1/bookings/:id/accept', () => problem(409, 'offer-full'));
    await open(PAGE);
    await press('Aceitar: José');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sua carona já está cheia. Para aceitar, cancele outra reserva antes.',
    );
    expect(await button('Aceitar: José')).toBeOnTheScreen();
  });

  it('still says why when the request went away with the refusal', async () => {
    have([JOSE]);
    phone.api.on('post', '/api/v1/bookings/:id/accept', () => {
      have([{ ...JOSE, status: 'cancelled_by_passenger' }]);
      return problem(409, 'already-booked');
    });
    await open(PAGE);
    await press('Aceitar: José');
    expect(
      await screen.findByText('José: Essa pessoa já conseguiu outra carona para este trajeto.'),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Aceitar: José' })).toBeNull();
  });

  it.each([
    ['accept', 'Aceitar', 'accepted', () => HttpResponse.error()],
    ['accept', 'Aceitar', 'accepted', () => problem(504)],
    ['decline', 'Recusar', 'declined', () => HttpResponse.error()],
  ] as const)('has no error to show when a lost %s was done after all', async (...row) => {
    const [what, label, status, lost] = row;
    have([JOSE]);
    phone.api.on('post', `/api/v1/bookings/:id/${what}`, () => {
      have([{ ...JOSE, status }]);
      return lost();
    });
    await open(PAGE);
    await press(`${label}: José`);
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Aceitar/ })).toBeNull());
    await settle();
    expect(screen.queryByText(/Sem conexão|Algo deu errado|instabilidade/)).toBeNull();
    if (what === 'accept') {
      await press('Cancelar esta reserva: José');
      expect(screen.queryByText(/Sem conexão|Algo deu errado|instabilidade/)).toBeNull();
    }
  });

  it('is over once the ride has left', async () => {
    jest.setSystemTime(new Date('2027-01-10T08:20:00-03:00'));
    have([JOSE, LUCIA]);
    await open(PAGE);
    await confirmed();
    expect(screen.queryByRole('button', { name: /^(Aceitar|Recusar|Editar)/ })).toBeNull();
  });
});

describe('the contact of a passenger', () => {
  const go = () => jest.spyOn(Linking, 'openURL');
  const follow = (name: string) =>
    act(async () => {
      const link = screen.getByRole('link', { name });
      (link.props as { onClick: (event: object) => void }).onClick({ persist: () => undefined });
    });

  it('calls, writes and opens the maps app', async () => {
    const opened = go().mockResolvedValue();
    have([LUCIA]);
    await open(PAGE);
    expect(await confirmed()).toHaveProp('accessibilityLabel', '1 1 9 1 2 3 4 5 6 7 8');
    await follow('Abrir no mapa: Lúcia');
    await follow('Ligar: Lúcia');
    await follow('WhatsApp: Lúcia');
    expect(opened.mock.calls).toEqual([
      [`https://www.google.com/maps/dir/?api=1&destination=${MEETING.lat},${MEETING.lng}`],
      ['tel:+5511912345678'],
      ['https://wa.me/5511912345678'],
    ]);
    opened.mockRejectedValueOnce(new Error(`cannot open ${MEETING.lat}`));
    await follow('Abrir no mapa: Lúcia');
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Não conseguimos abrir o mapa\./);
  });

  it('needs a connection', async () => {
    have([LUCIA]);
    await open(PAGE);
    await confirmed();
    await online(false);
    expect(screen.queryByText(NUMBER)).toBeNull();
    expect(drawn('MapMarker')).toEqual([]);
    expect(screen.getByText('Conecte-se para ver o contato.')).toBeOnTheScreen();
  });

  it('is hidden again when the API hides it', async () => {
    have([LUCIA]);
    server.use(http.get(url('/api/v1/bookings/:id/reveal'), () => problem(404)));
    await open(PAGE);
    expect(await screen.findByText('O contato não está disponível agora.')).toBeOnTheScreen();
    expectNoContact();
  });

  it('is never on the page of the booking, which leads here', async () => {
    have([LUCIA]);
    await open(`/booking/${LUCIA.id}`);
    await screen.findByText('Seu passageiro');
    await settle();
    expect(phone.api.reveals).toBe(0);
    await press('Ver minha oferta');
    await confirmed();
  });
});

describe('the contact is forgotten', () => {
  beforeEach(() => have([LUCIA]));

  it('when the passenger cancelled meanwhile', async () => {
    await open(PAGE);
    await confirmed();
    have([{ ...LUCIA, status: 'cancelled_by_passenger' }]);
    await online(false);
    await online(true);
    await waitFor(() => expect(screen.queryByText('Lúcia')).toBeNull());
    await settle();
    expectNoContact();
  });

  it('when the whole offer is gone from my rides', async () => {
    await open(PAGE);
    await confirmed();
    phone.api.rides = [];
    await act(async () => queryClient.invalidateQueries());
    await waitFor(() => expect(screen.queryByText('Lúcia')).toBeNull());
    await settle();
    expectNoContact();
  });

  it('when I cancel the offer, with everybody told', async () => {
    phone.api.on('delete', '/api/v1/offers/:id', () => {
      have([{ ...LUCIA, status: 'cancelled_by_driver' }], { status: 'cancelled' });
      return new HttpResponse(null, { status: 204 });
    });
    await open(PAGE);
    await confirmed();
    await press('Cancelar oferta');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'O passageiro confirmado será avisado do cancelamento.',
    );
    expect(screen.queryByText(/^Faltam menos de 2 horas/)).toBeNull();
    await press('Cancelar oferta');
    expect(await screen.findByText('Oferta cancelada')).toBeOnTheScreen();
    await settle();
    expectNoContact();
    expect(screen.queryByRole('button', { name: /^(Cancelar|Editar)/ })).toBeNull();
  });

  it('2 hours after the end of the event, with a way back', async () => {
    jest.setSystemTime(new Date('2027-01-10T13:28:00-03:00'));
    await open(PAGE);
    await confirmed();
    jest.setSystemTime(new Date('2027-01-10T13:29:30-03:00'));
    await later(MINUTE);
    await waitFor(() => expect(screen.queryByText(NUMBER)).toBeNull());
    expect(screen.getByText('O contato fica disponível só até o fim do evento.')).toBeOnTheScreen();
    await settle();
    expectNoContact();
  });

  it('at the end of the event, for a way there alone', async () => {
    have([{ ...LUCIA, direction: 'to_event' }]);
    jest.setSystemTime(new Date('2027-01-10T11:28:00-03:00'));
    await open(PAGE);
    await confirmed();
    jest.setSystemTime(new Date('2027-01-10T11:29:30-03:00'));
    await later(MINUTE);
    await waitFor(() => expect(screen.queryByText(NUMBER)).toBeNull());
    await settle();
    expectNoContact();
  });

  it('when I sign out', async () => {
    await open(PAGE);
    await confirmed();
    await act(() => signOut('user'));
    await settle();
    expectNoContact();
  });

  it('after 5 minutes in the background, and is read again at the return', async () => {
    await open(PAGE);
    await confirmed();
    await appIs('background');
    await later(4 * MINUTE);
    expect(contact()).toBeDefined();
    await later(MINUTE);
    expectNoContact();
    await appIs('active');
    await confirmed();
    expect(phone.api.reveals).toBe(2);
  });

  it('2 minutes after the page was closed', async () => {
    await open(`/event/${WORSHIP.id}`);
    await press(/^Minha oferta de carona/);
    await confirmed();
    await press('Voltar');
    await heading(WORSHIP.title);
    await later(2 * MINUTE + 1000);
    expect(contact()).toBeUndefined();
    expectNoContact();
  });
});

describe('cancelling', () => {
  it('counts the passengers, and warns less than 2 hours before', async () => {
    jest.setSystemTime(new Date('2027-01-10T06:30:00-03:00'));
    have([LUCIA, { ...LUCIA, id: id(82), counterpart: { first_name: 'Rute', tile: 3 } }]);
    await open(PAGE);
    await press('Cancelar oferta');
    expect(
      screen.getByText('Os 2 passageiros confirmados serão avisados do cancelamento.'),
    ).toBeOnTheScreen();
    expect(screen.getByText(/^Faltam menos de 2 horas para a saída/)).toBeOnTheScreen();
    await press('Não cancelar');
    expect(phone.api.calls).toEqual([]);
    await press('Cancelar esta reserva: Rute');
    expect(screen.getByRole('alert')).toHaveTextContent(/^A outra pessoa será avisada/);
    expect(screen.getByText(/^Faltam menos de 2 horas para a saída/)).toBeOnTheScreen();
  });

  it('does not count a way there that is over', async () => {
    jest.setSystemTime(new Date('2027-01-10T12:00:00-03:00'));
    have([LUCIA, { ...LUCIA, id: id(82), direction: 'to_event' }]);
    await open(PAGE);
    await press('Cancelar oferta');
    expect(
      screen.getByText('O passageiro confirmado será avisado do cancelamento.'),
    ).toBeOnTheScreen();
  });

  it('says why the offer could not be cancelled', async () => {
    have([]);
    phone.api.on('delete', '/api/v1/offers/:id', () => problem(503, 'rides-busy'));
    await open(PAGE);
    await press('Cancelar oferta');
    await press('Cancelar oferta');
    expect(await screen.findByText(/Espere um pouco/)).toBeOnTheScreen();
  });

  it('takes an invitation back', async () => {
    have([{ ...JOSE, initiated_by: 'driver' }]);
    answers('cancel', 'cancelled_by_driver');
    await open(PAGE);
    await heading('Convites enviados');
    expect(screen.queryByRole('button', { name: /^Aceitar/ })).toBeNull();
    await press('Cancelar convite: José');
    await press('Cancelar convite: José');
    await waitFor(() => expect(screen.queryByText('José')).toBeNull());
  });
});

it.each([
  [
    '2027-01-11',
    'O evento mudou, mas sua oferta continua com a saída antiga \\(domingo, 10 de jan\\.\\)\\. Edite',
  ],
  [
    '2027-01-09',
    'O evento mudou, mas sua oferta continua com a saída antiga \\(domingo, 10 de jan\\.\\)\\. Edite',
  ],
  ['2027-01-10', null],
])('says when the event moved away from the offer: %s', async (day, text) => {
  have([]);
  const [mine] = phone.api.rides;
  if (mine) {
    mine.event = {
      ...mine.event,
      starts_at: `${day}T09:00:00-03:00`,
      ends_at: `${day}T11:30:00-03:00`,
    };
  }
  await open(PAGE);
  await button('Editar oferta');
  if (text === null) expect(screen.queryByText(/^O evento mudou|^Saída:/)).toBeNull();
  else expect(screen.getByText(new RegExp(`^${text}`))).toBeOnTheScreen();
});

it('says what is left to do when the event moved and the old departure has passed', async () => {
  jest.setSystemTime(new Date('2027-01-08T09:00:00-03:00'));
  have([], { departure_at: '2027-01-08T08:15:00-03:00' });
  await open(PAGE);
  expect(await screen.findByText(/já passou .* Cancele esta oferta/)).toBeOnTheScreen();
  expect(await button('Cancelar oferta')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Editar oferta' })).toBeNull();
});

it('says the date when the ride leaves on the evening before', async () => {
  have([], { departure_at: '2027-01-09T22:00:00-03:00' });
  await open(PAGE);
  expect(await screen.findByText('Saída: sábado, 9 de jan.')).toBeOnTheScreen();
});

describe('without an offer', () => {
  it('says that it is gone', async () => {
    await open(PAGE);
    expect(await screen.findByRole('alert')).toHaveTextContent(/não está mais disponível/);
  });

  it('needs a connection the first time', async () => {
    await online(false);
    await open(PAGE);
    expect(await screen.findByText('Conecte-se para ver esta oferta.')).toBeOnTheScreen();
  });

  it('finds the offer of an event that has just ended', async () => {
    jest.setSystemTime(new Date('2027-01-10T12:00:00-03:00'));
    have([LUCIA]);
    const { rides } = phone.api;
    server.use(
      http.get(url('/api/v1/me/rides'), ({ request }) =>
        HttpResponse.json({
          items: new URL(request.url).searchParams.get('past') === 'true' ? rides : [],
          next_cursor: null,
        }),
      ),
    );
    await open(PAGE);
    await confirmed();
  });
});

it('lets no place and no contact out: storage, reports, routes and logs', async () => {
  const logs = (['log', 'info', 'warn', 'debug', 'error'] as const).map((level) =>
    jest.spyOn(console, level),
  );
  let stop = async () => undefined as void;
  const opened = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error(`${MEETING.lat}`));
  try {
    phone.api.on('post', '/api/v1/events/:id/offers', () => {
      have([JOSE]);
      return HttpResponse.json(MINE, { status: 201 });
    });
    answers('accept', 'accepted');
    const view = await open(`/event/${WORSHIP.id}`);
    stop = await measured();
    const routes: unknown[] = [];
    const note = () => routes.push(view.getPathnameWithParams(), view.getRouterState());
    await press('Ofereço carona');
    await press('Usar outro lugar');
    await moveMapTo(EXACT);
    await press('Confirmar este lugar');
    note();
    await userEvent.type(screen.getByLabelText('Carro (modelo e cor)'), 'Gol prata');
    await press('Oferecer carona');
    await press('Aceitar: José');
    await confirmed();
    note();
    await act(async () => {
      const link = screen.getByRole('link', { name: 'Abrir no mapa: José' });
      (link.props as { onClick: (event: object) => void }).onClick({ persist: () => undefined });
    });
    await screen.findByText(/^Não conseguimos abrir o mapa/);
    note();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(phone.api.calls[0]).toMatchObject({ body: { origin_point: EXACT } });

    await persistQueryClientSave({ queryClient, ...persistOptionsFor(MEMBER_ID) });
    await later(5000);
    expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'booking_decided', expect.anything());
    const stored = jest.mocked(AsyncStorage.setItem).mock.calls;
    expect(JSON.stringify(stored)).toContain(WORSHIP.title);
    const left = JSON.stringify([
      stored,
      jest.mocked(SecureStore.setItemAsync).mock.calls,
      routes,
      jest.mocked(logEvent).mock.calls,
      jest.mocked(Sentry.addBreadcrumb).mock.calls,
      jest.mocked(Sentry.captureMessage).mock.calls,
      logs.flatMap((spy) => spy.mock.calls.map((call) => call.map((part) => String(part)))),
    ]);
    for (const { lat, lng } of [EXACT, MEETING]) {
      expect(left).not.toContain(String(Math.abs(lat)).slice(0, 7));
      expect(left).not.toContain(String(Math.abs(lng)).slice(0, 7));
    }
    expect(left).not.toMatch(/91234|José|Gol prata/);
  } finally {
    await stop();
    logs.forEach((spy) => spy.mockRestore());
  }
});

it.each([390, 320])('has room for large text on a %i dp screen', async (width) => {
  have([JOSE, LUCIA]);
  await open(PAGE);
  await confirmed();
  await press('Cancelar oferta');
  await expectRoomForLargeText(width);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
});
