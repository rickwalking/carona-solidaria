import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { http } from 'msw';

import { getEnv } from '@/lib/config/env';
import { queryClient } from '@/lib/query/client';

import {
  AREA,
  asPassenger,
  button,
  drawn,
  expectRoomForLargeText,
  heading,
  nearby,
  online,
  open,
  press,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, id, offer, request, ridesFor } from '../support/rides';
import { problem, server, url } from '../support/server';

const phone = asPassenger();
const PAGE = `/event/${WORSHIP.id}`;
const SEARCH = '/api/v1/events/:id/offers/nearby';

const HELENA = nearby(61, {
  driver: { first_name: 'Helena', tile: 12 },
  distance_m: 600,
  direction: 'to_event',
  seats_left: 1,
});
const MARCOS = nearby(60);
const PAULO = nearby(62, {
  driver: { first_name: 'Paulo', tile: 30 },
  distance_m: 4400,
  direction: 'from_event',
  // The API gives a time, but nobody knows when an event is really over.
  departure_at: '2027-01-10T11:30:00-03:00',
});
const names = () => texts().filter((text) => ['Marcos', 'Helena', 'Paulo'].includes(text));

beforeEach(() => {
  phone.api.offers = [MARCOS, HELENA, PAULO];
});

it('lists the offers from my region, the nearest first', async () => {
  await open(PAGE);
  await button(/^Helena/);
  expect(names()).toEqual(['Helena', 'Marcos', 'Paulo']);
  // The centre is the point that the API gave for my region.
  expect(phone.api.searches).toEqual([`?lat=${AREA.lat}&lng=${AREA.lng}`]);
  expect(drawn('GoogleMap')).toEqual([]);
});

it('asks for my region first, on the screen of the event', async () => {
  phone.api.area = null;
  await open(PAGE);
  expect(
    await screen.findByText('Para mostrar caronas perto de você, diga de onde você costuma sair.'),
  ).toBeOnTheScreen();
  expect(phone.api.searches).toEqual([]);
  await press('Definir minha região');
  expect(await heading('De onde você costuma sair?')).toBeOnTheScreen();
});

it('asks for it too when the API has none', async () => {
  server.use(http.get(url(SEARCH), () => problem(409, 'location-required')));
  await open(PAGE);
  expect(await button('Definir minha região')).toBeOnTheScreen();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('filters by way and by seats', async () => {
  await open(PAGE);
  await button(/^Helena/);
  await userEvent.press(screen.getByRole('radio', { name: /^Volta, \d de/ }));
  expect(names()).toEqual(['Marcos', 'Paulo']);
  await userEvent.press(screen.getByRole('radio', { name: /^Ida, \d de/ }));
  expect(names()).toEqual(['Helena', 'Marcos']);
  await userEvent.press(screen.getByRole('radio', { name: /^Com lugar para 2\+/ }));
  expect(names()).toEqual(['Marcos']);
  await userEvent.press(screen.getByRole('radio', { name: /^Todas, \d de/ }));
  expect(names()).toEqual(['Marcos', 'Paulo']);
});

it('says when no offer passes the filters, and offers no filter that changes nothing', async () => {
  phone.api.offers = [HELENA];
  await open(PAGE);
  await button(/^Helena/);
  await userEvent.press(screen.getByRole('radio', { name: /^Volta, \d de/ }));
  expect(screen.getByText('Nenhuma carona com esses filtros.')).toBeOnTheScreen();
  await screen.unmount();
  queryClient.clear();
  phone.api.offers = [MARCOS, PAULO];
  await open(PAGE);
  await button(/^Marcos/);
  expect(screen.queryByRole('radio', { name: /^Com lugar para/ })).toBeNull();
});

it('filters for the seats that I already asked for', async () => {
  phone.api.offers = [MARCOS, HELENA, { ...PAULO, seats_left: 4 }];
  phone.api.rides = [ridesFor(WORSHIP, { requests: [request({ seats_needed: 4 })] })];
  await open(PAGE);
  await button(/^Helena/);
  await userEvent.press(await screen.findByRole('radio', { name: /^Com lugar para 4\+/ }));
  expect(names()).toEqual(['Paulo']);
});

it('offers to ask for a ride when nobody offers one', async () => {
  phone.api.offers = [];
  await open(PAGE);
  expect(
    await screen.findByText('Ainda ninguém ofereceu carona perto de você para este evento.'),
  ).toBeOnTheScreen();
  await press('Pedir carona');
  expect(await heading('Preciso de carona')).toBeOnTheScreen();
});

describe('on the map', () => {
  beforeEach(() => Object.assign(getEnv(), { mapsEnabled: true }));
  afterEach(() => Object.assign(getEnv(), { mapsEnabled: false }));

  const touch = (at: { lat: number; lng: number }) =>
    act(async () => {
      const [map] = drawn('GoogleMap');
      (map?.props.onPress as (event: object) => void)({
        nativeEvent: { coordinate: { latitude: at.lat, longitude: at.lng } },
      });
    });

  it('shows the same offers as regions, and opens one', async () => {
    phone.api.offers = [MARCOS, { ...PAULO, origin_area_point: { lat: -10.6, lng: -20.3 } }];
    await open(PAGE);
    await press('Ver no mapa');
    // Mine and theirs as circles; only the event has a mark.
    expect(drawn('MapCircle')).toHaveLength(3);
    for (const { props } of drawn('MapCircle')) expect(Number(props.radius)).toBeGreaterThan(249);
    expect(drawn('MapMarker')).toHaveLength(4);
    expect(screen.getByText(/^Cada círculo é uma região/)).toBeOnTheScreen();
    await touch(MARCOS.origin_area_point);
    const rows = await screen.findAllByRole('button', { name: /^Marcos.*lugares livres/ });
    await userEvent.press(rows.at(-1) as never);
    expect(await button('Pedir lugar')).toBeOnTheScreen();
    expect(drawn('GoogleMap')).toEqual([]);
  });

  it('asks which one when regions overlap, and goes back to the list', async () => {
    await open(PAGE);
    await press('Ver no mapa');
    await touch(MARCOS.origin_area_point);
    expect(screen.getByText('Há mais de uma carona aqui. Escolha uma:')).toBeOnTheScreen();
    await press('Helena');
    expect(await screen.findAllByRole('button', { name: /^Helena, .*1 lugar livre/ })).toHaveLength(
      2,
    );
    await press('Ver em lista');
    expect(drawn('GoogleMap')).toEqual([]);
    expect(names()).toEqual(['Helena', 'Marcos', 'Paulo']);
  });
});

describe('when it cannot be loaded', () => {
  it('keeps the last results when the searches of the day are used up', async () => {
    await open(PAGE);
    await button(/^Helena/);
    server.use(http.get(url(SEARCH), () => problem(429, 'nearby-limit')));
    await act(async () => queryClient.invalidateQueries());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Você fez muitas buscas hoje. A lista volta a atualizar amanhã.',
    );
    expect(names()).toEqual(['Helena', 'Marcos', 'Paulo']);
    // Another try today would not help.
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull();
  });

  it('reads my region again when it moved, before the next search', async () => {
    server.use(http.get(url(SEARCH), () => problem(403, 'search-too-far'), { once: true }));
    await open(PAGE);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sua região mudou. Atualize a lista para ver as caronas perto de você.',
    );
    phone.api.area = { lat: -10.501874, lng: -20.250257 };
    await press('Tentar de novo');
    expect(await button(/^Helena/)).toBeOnTheScreen();
    expect(phone.api.searches.at(-1)).toBe('?lat=-10.501874&lng=-20.250257');
  });

  it('says that it needs a connection', async () => {
    await open(PAGE);
    await button(/^Helena/);
    await online(false);
    expect(screen.getByText('Conecte-se para ver as caronas perto de você.')).toBeOnTheScreen();
    expect(names()).toEqual([]);
  });

  it('goes away when the event was cancelled meanwhile', async () => {
    server.use(http.get(url(SEARCH), () => problem(409, 'event-closed')));
    await open(PAGE);
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Caronas oferecidas' })).toBeNull();
  });
});

describe('what I have already', () => {
  it('comes first, each with the way to it', async () => {
    const invited = booking({
      id: id(70),
      status: 'pending',
      initiated_by: 'driver',
      direction: 'from_event',
      counterpart: { first_name: 'Helena', tile: 12 },
    });
    phone.api.bookings = [booking()];
    phone.api.rides = [ridesFor(WORSHIP, { bookings: [booking(), invited] })];
    await open(PAGE);
    expect(await button(/^Convite de Helena/)).toHaveTextContent(/Volta · Responder/);
    // Nothing is left to ask for.
    expect(screen.queryByRole('button', { name: /^(Preciso de|Pedir) carona/ })).toBeNull();
    await press(/^Reserva com Marcos/);
    expect(await screen.findByText('Seu motorista')).toBeOnTheScreen();
  });

  it('leaves the other way to ask for', async () => {
    phone.api.rides = [ridesFor(WORSHIP, { offers: [offer({ direction: 'to_event' })] })];
    await open(PAGE);
    expect(await button('Pedir carona para a volta')).toBeOnTheScreen();
  });

  it('opens my request', async () => {
    phone.api.rides = [ridesFor(WORSHIP, { requests: [request()] })];
    await open(PAGE);
    await press(/^Meu pedido de carona/);
    expect(await heading('Meu pedido')).toBeOnTheScreen();
  });
});

it.each([390, 320])('has room for large text on a %i dp screen', async (width) => {
  phone.api.rides = [ridesFor(WORSHIP, { requests: [request({ direction: 'to_event' })] })];
  await open(PAGE);
  await button(/^Helena/);
  await settle();
  await expectRoomForLargeText(width);
  await press('Ver no mapa');
  await expectRoomForLargeText(width);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
});
