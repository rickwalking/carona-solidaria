import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { http, HttpResponse } from 'msw';

import type { OfferRead } from '@/api/generated/model';
import { getEnv } from '@/lib/config/env';
import { queryClient } from '@/lib/query/client';

import {
  asPassenger,
  button,
  drawn,
  expectRoomForLargeText,
  heading,
  nearbyRequest,
  online,
  open,
  press,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, id, offer, ridesFor } from '../support/rides';
import { problem, server, url } from '../support/server';

const phone = asPassenger();
const EVENT = `/event/${WORSHIP.id}`;
const JOSE = nearbyRequest(60, { notes: 'Levo um violão' });
const PAGE = `/request/${JOSE.id}/invite?event=${WORSHIP.id}`;
const INVITE = '/api/v1/requests/:id/invite';
const MINE = offer({ seats_total: 4 });
const INVITED = booking({
  id: id(80),
  request_id: JOSE.id,
  role: 'driver',
  status: 'pending',
  initiated_by: 'driver',
  seats: 3,
  accompanying_minors: 2,
  counterpart: JOSE.passenger,
});

const have = (...offers: Partial<OfferRead>[]) => {
  phone.api.rides = [
    ridesFor(WORSHIP, { offers: offers.map((changes) => ({ ...MINE, ...changes })) }),
  ];
};
const showRequests = async () => {
  await userEvent.press(await screen.findByRole('radio', { name: /^Pedidos de carona/ }));
};

beforeEach(() => {
  phone.api.requests = [JOSE];
  have({});
});

describe('the requests near me', () => {
  it.each<[string, Partial<OfferRead>[]]>([
    ['no offer', []],
    ['a full one', [{ status: 'full' }]],
    ['a cancelled one', [{ status: 'cancelled' }]],
    ['one that has left', [{ departure_at: '2027-01-05T11:00:00-03:00' }]],
  ])('are not there with %s', async (_name, offers) => {
    have(...offers);
    await open(EVENT);
    await heading('Caronas oferecidas');
    await settle();
    expect(screen.queryByRole('radio', { name: /^Pedidos de carona/ })).toBeNull();
  });

  it('come the nearest first, with first name, region, seats and children', async () => {
    phone.api.requests = [
      nearbyRequest(61, { distance_m: 4000, passenger: { first_name: null, tile: 3 } }),
      JOSE,
    ];
    await open(EVENT);
    await showRequests();
    const rows = await screen.findAllByRole('button', { name: /a cerca de/ });
    expect(rows.map(({ props }) => String(props.accessibilityLabel))).toEqual([
      'José, 1 adulto e 2 crianças, ida e volta, a cerca de 2 quilômetros de você.',
      'Passageiro, 1 adulto e 2 crianças, ida e volta, a cerca de 4 quilômetros de você.',
    ]);
    expect(screen.getAllByText('1 adulto + 2 crianças')).toHaveLength(2);
  });

  it('can be none', async () => {
    phone.api.requests = [];
    await open(EVENT);
    await showRequests();
    expect(await screen.findByText('Nenhum pedido perto de você por enquanto.')).toBeOnTheScreen();
  });

  it('go away when the API knows no open offer any more', async () => {
    await open(EVENT);
    await screen.findByRole('radio', { name: /^Pedidos de carona/ });
    server.use(
      http.get(url('/api/v1/events/:id/requests/nearby'), () => {
        have({ status: 'full' });
        return problem(409, 'offer-required');
      }),
    );
    await showRequests();
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: /^Pedidos de carona/ })).toBeNull(),
    );
    expect(await heading('Caronas oferecidas')).toBeOnTheScreen();
  });
});

describe('inviting', () => {
  it('shows who it is about first, and ends at my offer', async () => {
    Object.assign(getEnv(), { mapsEnabled: true });
    try {
      phone.api.on('post', INVITE, () => {
        have({ bookings: [INVITED] });
        return HttpResponse.json(INVITED, { status: 201 });
      });
      await open(EVENT);
      await showRequests();
      await press(/^José/);
      expect(await button('Convidar para minha carona')).toBeOnTheScreen();
      expect(screen.getByText('1 adulto + 2 crianças')).toBeOnTheScreen();
      expect(screen.getByText('Levo um violão')).toBeOnTheScreen();
      // A region, never a mark on a place.
      expect(drawn('MapCircle')).toHaveLength(1);
      expect(Number(drawn('MapCircle')[0]?.props.radius)).toBeGreaterThanOrEqual(250);
      const read = texts();
      expect(read[read.indexOf('Convidar para minha carona') - 1]).toBe(
        'Se a pessoa aceitar, você verá o telefone e o ponto de encontro dela, e ela verá seu nome, telefone e carro.',
      );
      await userEvent.press(screen.getByRole('radio', { name: /^Ida,/ }));
      await press('Convidar para minha carona');
      expect(await screen.findByText(/^Convite enviado\. /)).toBeOnTheScreen();
      await heading('Convites enviados');
      expect(phone.api.calls).toMatchObject([
        {
          path: `/api/v1/requests/${JOSE.id}/invite`,
          key: expect.stringMatching(/^[\da-f-]{36}$/) as string,
          body: { offer_id: MINE.id, direction: 'to_event' },
        },
      ]);
    } finally {
      Object.assign(getEnv(), { mapsEnabled: false });
    }
  });

  it('has only the way that my offer shares', async () => {
    have({ direction: 'to_event' });
    await open(PAGE);
    await button('Convidar para minha carona');
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(screen.getByText(/^Ida, para o evento/)).toBeOnTheScreen();
  });

  it('is not possible without a shared way or enough seats', async () => {
    have({ seats_total: 2 });
    await open(PAGE);
    expect(await button('Convidar para minha carona')).toBeDisabled();
    expect(screen.getByText('Só há 2 lugares livres.')).toBeOnTheScreen();
    have({ direction: 'to_event' });
    phone.api.requests = [{ ...JOSE, direction: 'from_event' }];
    await act(async () => queryClient.invalidateQueries());
    expect(await screen.findByText(/^Os trajetos não combinam/)).toBeOnTheScreen();
  });

  it('says why when my offer fills up while the page is open', async () => {
    await open(PAGE);
    await button('Convidar para minha carona');
    have({ status: 'full' });
    await act(async () => queryClient.invalidateQueries());
    expect(await screen.findByText(/^Sua carona já está cheia/)).toBeOnTheScreen();
    expect(await button('Convidar para minha carona')).toBeDisabled();
  });

  it('says that I invited already', async () => {
    have({ bookings: [INVITED] });
    await open(EVENT);
    await showRequests();
    await press(/^José, .*Convite enviado/);
    expect(await screen.findByText(/^Você já convidou esta pessoa/)).toBeOnTheScreen();
    await press('Ver minha oferta');
    await heading('Convites enviados');
  });

  it.each([
    [409, 'offer-full', /^Sua carona já está cheia/],
    [409, 'already-booked', /^Essa pessoa já conseguiu outra carona/],
    [409, 'already-requested', /^Essa pessoa já tem um pedido/],
    [409, 'request-closed', /^Este pedido já foi atendido/],
  ])('says what %i %s means, also when the request is gone', async (status, type, text) => {
    phone.api.on('post', INVITE, () => {
      phone.api.requests = [];
      return problem(status, type);
    });
    await open(PAGE);
    await press('Convidar para minha carona');
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('is gone, or needs a connection', async () => {
    phone.api.requests = [];
    await open(PAGE);
    expect(await screen.findByRole('alert')).toHaveTextContent(/já foi atendido/);
    await screen.unmount();
    queryClient.clear();
    await online(false);
    await open(PAGE);
    expect(
      await screen.findByText('Conecte-se para ver os pedidos perto de você.'),
    ).toBeOnTheScreen();
  });
});

it.each([390, 320])('has room for large text on a %i dp screen', async (width) => {
  await open(EVENT);
  await showRequests();
  await button(/^José/);
  await settle();
  await expectRoomForLargeText(width);
  await press(/^José/);
  await button('Convidar para minha carona');
  await settle();
  await expectRoomForLargeText(width);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
});
