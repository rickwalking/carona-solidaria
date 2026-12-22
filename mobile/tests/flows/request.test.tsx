import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { http, HttpResponse } from 'msw';

import type { RequestRead } from '@/api/generated/model';
import { getEnv } from '@/lib/config/env';

import {
  asPassenger,
  button,
  EXACT,
  expectRoomForLargeText,
  heading,
  moveMapTo,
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
const FORM = `/request/new?event=${WORSHIP.id}`;
const CREATE = '/api/v1/events/:id/requests';
const MINE = request({ status: 'open', seats_needed: 3, accompanying_minors: 2 });
const PAGE = `/request/${MINE.id}`;
const INVITED = booking({
  id: id(70),
  request_id: MINE.id,
  status: 'pending',
  initiated_by: 'driver',
  direction: 'round_trip',
});
const ACCEPTED = {
  ...INVITED,
  status: 'accepted' as const,
  decided_at: '2027-01-05T12:00:00-03:00',
};

const radio = (name: RegExp) => screen.getByRole('radio', { name });
const more = (name: RegExp) =>
  act(async () => {
    const { onAccessibilityAction } = screen.getByRole('adjustable', { name }).props as {
      onAccessibilityAction: (event: object) => void;
    };
    onAccessibilityAction({ nativeEvent: { actionName: 'increment' } });
  });
const have = (things: Parameters<typeof ridesFor>[1]) => {
  phone.api.rides = [ridesFor(WORSHIP, things)];
};

describe('asking for a ride', () => {
  beforeEach(() => {
    phone.api.on('post', CREATE, ({ body }) => {
      const answer: RequestRead = { ...MINE, ...(body as object) };
      have({ requests: [answer] });
      return HttpResponse.json(answer, { status: 201 });
    });
  });

  it('sends the way, the people and what I wrote', async () => {
    await open(FORM);
    await button('Pedir carona');
    await more(/^Crianças/);
    await userEvent.press(radio(/^Volta,/));
    await userEvent.type(screen.getByLabelText(/^Observações/), ' Levo uma cadeira de rodas. ');
    const read = texts();
    expect(read[read.indexOf('Pedir carona') - 1]).toMatch(/^Se o motorista aceitar, ele verá/);
    await press('Pedir carona');
    expect(
      await screen.findByText('Pedido publicado. Motoristas perto de você serão avisados.'),
    ).toBeOnTheScreen();
    expect(phone.api.calls.map(({ path, body }) => ({ path, body }))).toEqual([
      {
        path: `/api/v1/events/${WORSHIP.id}/requests`,
        body: {
          direction: 'from_event',
          seats_needed: 2,
          accompanying_minors: 1,
          notes: 'Levo uma cadeira de rodas.',
        },
      },
    ]);
    expect(await heading('Meu pedido')).toBeOnTheScreen();
  });

  it('needs a place when none is saved', async () => {
    Object.assign(getEnv(), { mapsEnabled: true });
    try {
      phone.api.area = null;
      await open(FORM);
      expect(await screen.findByText('Nenhum ponto escolhido')).toBeOnTheScreen();
      await press('Pedir carona');
      expect(screen.getByText('Escolha onde você vai esperar.')).toBeOnTheScreen();
      expect(phone.api.calls).toEqual([]);
      await press('Escolher um ponto');
      await moveMapTo(EXACT);
      await press('Confirmar este lugar');
      await press('Pedir carona');
      await screen.findByText(/^Pedido publicado/);
      expect(phone.api.calls).toMatchObject([{ body: { pickup_point: EXACT } }]);
    } finally {
      Object.assign(getEnv(), { mapsEnabled: false });
    }
  });

  it('leaves it to the API when my region could not be read', async () => {
    server.use(http.get(url('/api/v1/me/location'), () => problem(500)));
    phone.api.on('post', CREATE, () => {
      phone.api.area = null;
      server.use(
        http.get(url('/api/v1/me/location'), () =>
          HttpResponse.json({ area_point: null, changes_left_today: 3 }),
        ),
      );
      return problem(409, 'location-required');
    });
    await open(FORM);
    await button('Pedir carona');
    await settle();
    expect(screen.getByText('No ponto que você salvou, se já salvou um')).toBeOnTheScreen();
    await press('Pedir carona');
    expect(await screen.findByText(/^Diga de onde você costuma sair/)).toBeOnTheScreen();
    expect(await screen.findByText('Nenhum ponto escolhido')).toBeOnTheScreen();
  });

  it.each([
    ['one way', /^Ida,/, 'to_event'],
    ['both ways, as it starts', null, 'round_trip'],
  ] as const)('never asks for another way after a lost answer: %s', async (_name, way, sent) => {
    phone.api.on('post', CREATE, () => {
      // It was made, but the phone never hears of it.
      have({ requests: [{ ...MINE, direction: sent }] });
      return HttpResponse.error();
    });
    await open(FORM);
    await button('Pedir carona');
    if (way !== null) await userEvent.press(radio(way));
    await press('Pedir carona');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Pedir carona' })).toBeDisabled(),
    );
    expect(screen.getByRole('button', { name: 'Pedir carona' }).props.accessibilityHint).toBe(
      'Você já pediu carona para a ida',
    );
    expect(screen.queryAllByRole('alert').map(({ props }) => props.children as unknown)).toEqual(
      [],
    );
    await userEvent.press(screen.getByRole('button', { name: 'Pedir carona' }));
    expect(phone.api.calls).toMatchObject([{ body: { direction: sent } }]);
  });

  it('cannot repeat a way that I asked for, ride or drive', async () => {
    have({
      requests: [request({ direction: 'to_event' })],
      offers: [offer({ direction: 'from_event' })],
    });
    await open(FORM);
    expect(await button('Pedir carona')).toBeDisabled();
    expect(radio(/^Ida, Você já pediu carona para a ida/)).toBeDisabled();
    expect(radio(/^Volta, Você já oferece carona para a volta/)).toBeDisabled();
  });

  it.each([
    ['pickup-too-far', 422, /^Este ponto fica longe demais do evento/],
    ['already-requested', 409, /^Você já tem um pedido para este trajeto/],
    ['event-closed', 409, /evento/],
  ])('says what %s means, and keeps what was filled in', async (type, status, text) => {
    phone.api.on('post', CREATE, () => problem(status, type));
    await open(FORM);
    await button('Pedir carona');
    await more(/^Adultos/);
    await userEvent.type(screen.getByLabelText(/^Observações/), 'Moro longe');
    await press('Pedir carona');
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByDisplayValue('Moro longe')).toBeOnTheScreen();
    expect(screen.getByText(/O motorista vai ver: 2 adultos\./)).toBeOnTheScreen();
  });

  it('is gone for an event that nobody knows', async () => {
    await open('/request/new?event=nada');
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    await press('Voltar');
    expect(await heading('Eventos')).toBeOnTheScreen();
  });
});

describe('my request', () => {
  it('says how it stands and what I asked for', async () => {
    have({ requests: [{ ...MINE, notes: 'Levo mala' }] });
    await open(PAGE);
    expect(await screen.findByText('Aguardando motorista')).toBeOnTheScreen();
    expect(screen.getByText('Ida e volta · 1 adulto e 2 crianças')).toBeOnTheScreen();
    expect(screen.getByText('Levo mala')).toBeOnTheScreen();
    expect(screen.getByText(/^Nenhum convite por enquanto/)).toBeOnTheScreen();
  });

  it('accepts an invitation, with the notice first, and shows the ride', async () => {
    have({ requests: [MINE], bookings: [INVITED] });
    phone.api.on('post', '/api/v1/bookings/:id/accept', () => {
      phone.api.bookings = [ACCEPTED];
      have({ requests: [{ ...MINE, status: 'matched' }], bookings: [ACCEPTED] });
      return ACCEPTED;
    });
    await open(PAGE);
    expect(await heading('Marcos convidou você para a ida e a volta')).toBeOnTheScreen();
    const read = texts();
    expect(read[read.indexOf('Aceitar') - 1]).toBe(
      'Ao aceitar, você mostra ao motorista seu telefone e seu ponto de encontro exato. Isso não pode ser desfeito depois.',
    );
    await press('Aceitar');
    expect(await button('Ligar')).toBeOnTheScreen();
    expect(phone.api.calls).toMatchObject([{ path: `/api/v1/bookings/${INVITED.id}/accept` }]);
    await press('Voltar');
    expect(await screen.findByText('Confirmada')).toBeOnTheScreen();
    await press('Ver minha reserva');
    expect(await screen.findByText('Seu motorista')).toBeOnTheScreen();
  });

  it('declines an invitation and stays open', async () => {
    have({ requests: [MINE], bookings: [INVITED] });
    phone.api.on('post', '/api/v1/bookings/:id/decline', () => {
      const declined = { ...INVITED, status: 'declined' as const };
      have({ requests: [MINE], bookings: [declined] });
      return declined;
    });
    await open(PAGE);
    await press('Recusar');
    expect(await screen.findByText(/^Nenhum convite por enquanto/)).toBeOnTheScreen();
    expect(phone.api.calls).toHaveLength(1);
  });

  it('says why an answer was refused, and reads the ride again', async () => {
    have({ requests: [MINE], bookings: [INVITED] });
    phone.api.on('post', '/api/v1/bookings/:id/accept', () => problem(409, 'offer-full'));
    await open(PAGE);
    await press('Aceitar');
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    have({ requests: [MINE] });
    await online(false);
    await online(true);
    expect(await screen.findByText(/^Nenhum convite por enquanto/)).toBeOnTheScreen();
  });

  it('is cancelled only after the consequence was read', async () => {
    have({ requests: [MINE], bookings: [INVITED] });
    phone.api.on('delete', '/api/v1/requests/:id', () => {
      have({ requests: [{ ...MINE, status: 'cancelled' }] });
      return { ...MINE, status: 'cancelled' };
    });
    await open(PAGE);
    await press('Cancelar pedido');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /^Os motoristas não vão mais ver seu pedido/,
    );
    await press('Não cancelar');
    expect(phone.api.calls).toEqual([]);
    await press('Cancelar pedido');
    await press('Cancelar pedido');
    expect(await screen.findByText('Cancelado')).toBeOnTheScreen();
    expect(phone.api.calls).toMatchObject([
      { method: 'delete', path: `/api/v1/requests/${MINE.id}` },
    ]);
    expect(screen.queryByRole('button', { name: 'Cancelar pedido' })).toBeNull();
  });

  it('offers nothing to do once the event is over', async () => {
    const past = {
      ...WORSHIP,
      starts_at: '2027-01-05T08:00:00-03:00',
      ends_at: '2027-01-05T10:00:00-03:00',
    };
    phone.api.rides = [ridesFor(past, { requests: [MINE], bookings: [INVITED] })];
    await open(PAGE);
    await heading('Meu pedido');
    await settle();
    expect(screen.queryByRole('button', { name: 'Aceitar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar pedido' })).toBeNull();
  });

  it('is gone when it is not mine', async () => {
    await open(`/request/${id(97)}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(/não está mais disponível/);
  });
});

it.each([390, 320])('has room for large text on a %i dp screen', async (width) => {
  have({
    requests: [{ ...MINE, direction: 'to_event' }],
    bookings: [{ ...INVITED, direction: 'to_event' }],
  });
  await open(PAGE);
  await button('Aceitar');
  await expectRoomForLargeText(width);
  await screen.unmount();
  await open(FORM);
  await button('Pedir carona');
  await waitFor(() => expect(radio(/^Ida, /)).toBeDisabled());
  await expectRoomForLargeText(width);
});
