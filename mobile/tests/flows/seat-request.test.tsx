import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { HttpResponse } from 'msw';

import type { BookingCreate, BookingRead } from '@/api/generated/model';
import { getEnv } from '@/lib/config/env';
import { queryClient } from '@/lib/query/client';

import {
  AREA,
  asPassenger,
  button,
  drawn,
  EXACT,
  expectRoomForLargeText,
  heading,
  held,
  moveMapTo,
  nearby,
  online,
  open,
  press,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, id, request, ridesFor } from '../support/rides';
import { problem } from '../support/server';

const phone = asPassenger();
const MARCOS = nearby(60, { notes: 'Saio da praça.' });
const OFFER = `/offer/${MARCOS.id}?event=${WORSHIP.id}`;
const FORM = `/offer/${MARCOS.id}/book?event=${WORSHIP.id}`;
const BOOK = '/api/v1/offers/:id/bookings';
const NOTICE =
  'Se o motorista aceitar, ele verá seu telefone e seu ponto de encontro exato. Isso não pode ser desfeito depois.';
const PENDING = booking({ id: id(80), status: 'pending', direction: 'round_trip' });

const radio = (name: RegExp) => screen.getByRole('radio', { name });
const counter = (name: RegExp) => screen.getByRole('adjustable', { name });
const more = async (name: RegExp, times = 1) => {
  for (let i = 0; i < times; i += 1) await step(name, 'increment');
};
const step = (name: RegExp, actionName: 'increment' | 'decrement') =>
  act(async () => {
    const { onAccessibilityAction } = counter(name).props as {
      onAccessibilityAction: (event: object) => void;
    };
    onAccessibilityAction({ nativeEvent: { actionName } });
  });

beforeEach(() => {
  phone.api.offers = [MARCOS];
  phone.api.on('post', BOOK, ({ body }) => {
    // The API never gives an exact place back.
    const { pickup_point: _point, ...asked } = body as BookingCreate;
    const answer = { ...PENDING, ...asked } as BookingRead;
    phone.api.bookings = [answer];
    return HttpResponse.json(answer, { status: 201 });
  });
});

describe('the offer', () => {
  it('shows what others may know about it, and leads to the form', async () => {
    await open(OFFER);
    expect(await heading('Marcos')).toBeOnTheScreen();
    for (const fact of [
      'Ida e volta',
      'Sai às 8h15',
      'a ~2 km de você',
      '3 lugares livres.',
      'Saio da praça.',
      'Membro aprovado pela coordenação.',
    ]) {
      expect(screen.getByText(fact)).toBeOnTheScreen();
    }
    await press('Pedir lugar');
    expect(await button('Enviar pedido')).toBeOnTheScreen();
  });

  it('says why nothing can be asked for, or leads to what I asked for', async () => {
    phone.api.rides = [
      ridesFor(WORSHIP, { bookings: [booking({ offer_id: id(99), direction: 'round_trip' })] }),
    ];
    await open(OFFER);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Pedir lugar' })).toBeDisabled());
    await screen.unmount();
    queryClient.clear();
    phone.api.bookings = [{ ...PENDING, offer_id: MARCOS.id }];
    phone.api.rides = [ridesFor(WORSHIP, { bookings: phone.api.bookings })];
    await open(OFFER);
    await press('Ver meu pedido');
    expect(await screen.findByText('Aguardando motorista')).toBeOnTheScreen();
  });

  it.each([
    ['is not in the results', `/offer/${id(98)}?event=${WORSHIP.id}`],
    ['has an address that means nothing', '/offer/nada?event=tudo'],
  ])('is gone when it %s', async (_name, path) => {
    await open(path);
    expect(await screen.findByRole('alert')).toHaveTextContent(/não está mais disponível/);
    await press('Voltar');
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('is never kept for a time without a connection', async () => {
    await online(false);
    await open(OFFER);
    expect(await screen.findByText('Conecte-se para ver esta carona.')).toBeOnTheScreen();
  });
});

describe('the form', () => {
  it('sends the ride, the people and no place when the saved one is used', async () => {
    await open(FORM);
    expect(await screen.findByText('No ponto que você salvou')).toBeOnTheScreen();
    await more(/^Adultos/);
    await more(/^Crianças/);
    expect(screen.getByText(/O motorista vai ver: 2 adultos e 1 criança\./)).toBeOnTheScreen();
    await userEvent.press(radio(/^Ida,/));
    await press('Enviar pedido');
    expect(
      await screen.findByText('Pedido enviado. Avisamos quando o motorista responder.'),
    ).toBeOnTheScreen();
    expect(phone.api.calls).toMatchObject([
      {
        path: `/api/v1/offers/${MARCOS.id}/bookings`,
        body: { direction: 'to_event', seats: 3, accompanying_minors: 1 },
      },
    ]);
    expect(phone.api.calls[0]?.body).not.toHaveProperty('pickup_point');
    // The form is not behind the booking, where it could be sent again.
    await press('Voltar');
    expect(screen.queryByRole('button', { name: 'Enviar pedido' })).toBeNull();
  });

  it('puts the notice right above the action', async () => {
    await open(FORM);
    await button('Enviar pedido');
    const read = texts();
    expect(read[read.indexOf('Enviar pedido') - 1]).toBe(NOTICE);
  });

  it('never offers more seats than there are', async () => {
    phone.api.offers = [{ ...MARCOS, seats_left: 2 }];
    await open(FORM);
    await button('Enviar pedido');
    await more(/^Crianças/, 3);
    expect(screen.getByText('Só há 2 lugares livres.')).toBeOnTheScreen();
    await more(/^Adultos/, 2);
    await press('Enviar pedido');
    await screen.findByText(/^Pedido enviado\. /);
    expect(phone.api.calls).toMatchObject([{ body: { seats: 2, accompanying_minors: 1 } }]);
  });

  it('says so when the seats that I chose are taken meanwhile', async () => {
    await open(FORM);
    await button('Enviar pedido');
    await more(/^Adultos/, 2);
    phone.api.offers = [{ ...MARCOS, seats_left: 1 }];
    await act(async () => queryClient.invalidateQueries());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Enviar pedido' })).toBeDisabled(),
    );
    const hint = screen.getByRole('button', { name: 'Enviar pedido' }).props
      .accessibilityHint as string;
    expect(hint).toBe('Só há 1 lugar livre.');
  });

  it('has only the way of a one-way offer', async () => {
    phone.api.offers = [{ ...MARCOS, direction: 'from_event' }];
    await open(FORM);
    await button('Enviar pedido');
    expect(screen.queryByRole('radio')).toBeNull();
    await press('Enviar pedido');
    await screen.findByText(/^Pedido enviado\. /);
    expect(phone.api.calls).toMatchObject([{ body: { direction: 'from_event' } }]);
  });

  it('cannot choose a way that I already have, and says so', async () => {
    phone.api.rides = [ridesFor(WORSHIP, { bookings: [booking({ offer_id: id(99) })] })];
    await open(FORM);
    await waitFor(() => expect(radio(/^Ida, Você já tem carona para a ida/)).toBeDisabled());
    expect(radio(/^Ida e volta, Você já tem carona para a ida/)).toBeDisabled();
    expect(radio(/^Volta/)).toBeChecked();
  });

  it('sends another place when I choose one, and takes it back', async () => {
    Object.assign(getEnv(), { mapsEnabled: true });
    try {
      const view = await open(FORM);
      await press('Escolher outro ponto');
      await moveMapTo(EXACT);
      await press('Confirmar este lugar');
      expect(screen.getByText('No ponto que você marcou no mapa')).toBeOnTheScreen();
      await press('Usar o ponto salvo');
      expect(screen.getByText('No ponto que você salvou')).toBeOnTheScreen();
      await press('Escolher outro ponto');
      expect(drawn('GoogleMap')[0]?.props.initialRegion).toMatchObject({ latitude: AREA.lat });
      await moveMapTo(EXACT);
      await press('Confirmar este lugar');
      await press('Enviar pedido');
      await screen.findByText(/^Pedido enviado\. /);
      expect(phone.api.calls).toMatchObject([{ body: { pickup_point: EXACT } }]);
      // It went to the API and nowhere else.
      await settle();
      expect(view.getSearchParams()).toEqual({ id: PENDING.id, sent: '1' });
      const kept = JSON.stringify([
        queryClient
          .getQueryCache()
          .getAll()
          .map(({ state }) => state),
        queryClient
          .getMutationCache()
          .getAll()
          .map(({ state }) => state),
      ]);
      expect(kept).not.toContain(String(EXACT.lat));
    } finally {
      Object.assign(getEnv(), { mapsEnabled: false });
    }
  });

  it('has a bar that shows the last part and never sends', async () => {
    await open(FORM);
    await button('Enviar pedido');
    const layout = (y: number, height: number) => ({ nativeEvent: { layout: { y, height } } });
    const scroller = drawn('RCTScrollView').at(-1);
    const parts = (scroller?.children ?? []).flatMap((child) =>
      typeof child === 'string' ? [] : (child.children ?? []),
    );
    const ending = parts.at(-1);
    await act(async () => {
      (scroller?.props.onLayout as (event: object) => void)(layout(0, 700));
      if (typeof ending === 'object')
        (ending.props.onLayout as (event: object) => void)(layout(900, 500));
    });
    const bar = await button('Continue: onde você vai esperar');
    await userEvent.press(bar);
    await settle();
    expect(phone.api.calls).toEqual([]);
    expect(screen.getByRole('button', { name: 'Enviar pedido' })).toBeOnTheScreen();
    await act(async () =>
      (scroller?.props.onScroll as (event: object) => void)({
        nativeEvent: { contentOffset: { x: 0, y: 800 } },
      }),
    );
    expect(screen.queryByRole('button', { name: 'Continue: onde você vai esperar' })).toBeNull();
  });

  it.each([
    [409, 'offer-full', /lugar/],
    [409, 'already-booked', /^Você já tem carona confirmada para este trajeto\.$/],
    [409, 'role-conflict', /^Você já está combinado para este trajeto/],
    [409, 'direction-mismatch', /trajeto|só/],
    [409, 'event-closed', /evento/],
    [404, 'offer-not-found', /não está mais disponível/],
    [409, 'already-requested', /já tem um pedido/],
    [409, 'offer-departed', /já saiu/],
    [422, 'pickup-too-far', /longe demais/],
    [503, 'rides-busy', /Espere um pouco/],
  ])('says what %i %s means, and keeps what was filled in', async (status, type, text) => {
    phone.api.on('post', BOOK, () => problem(status, type));
    await open(FORM);
    await button('Enviar pedido');
    await more(/^Adultos/);
    await userEvent.press(radio(/^Volta,/));
    // The offer can leave the results at the same time: the form stays.
    phone.api.offers = [];
    await press('Enviar pedido');
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    await settle();
    expect(screen.getByText(/O motorista vai ver: 2 adultos\./)).toBeOnTheScreen();
    expect(radio(/^Volta,/)).toBeChecked();
    expect(await button('Enviar pedido')).toBeEnabled();
  });

  it('keeps the reason of a refusal when my rides show the same', async () => {
    phone.api.on('post', BOOK, () => {
      phone.api.rides = [
        ridesFor(WORSHIP, { bookings: [booking({ offer_id: id(99), direction: 'round_trip' })] }),
      ];
      return problem(409, 'already-booked');
    });
    await open(FORM);
    await press('Enviar pedido');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Enviar pedido' })).toBeDisabled(),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Você já tem carona confirmada para este trajeto.',
    );
  });

  it('sends one request for a double tap', async () => {
    const answer = held();
    phone.api.on('post', BOOK, async () => {
      await answer.wait;
      phone.api.bookings = [PENDING];
      return PENDING;
    });
    await open(FORM);
    const send = await button('Enviar pedido');
    const { onClick } = send.props as { onClick: (event: object) => void };
    // Two taps before the screen could show the first one.
    await act(async () => {
      onClick({ nativeEvent: {}, persist: () => undefined });
      onClick({ nativeEvent: {}, persist: () => undefined });
    });
    await waitFor(() => expect(phone.api.calls).toHaveLength(1));
    await answer.release();
    await screen.findByText(/^Pedido enviado\. /);
    expect(phone.api.calls).toHaveLength(1);
    expect(phone.api.calls[0]?.key).toMatch(/^[\da-f-]{36}$/);
  });

  it.each([
    ['the answer was lost', () => HttpResponse.error()],
    ['there were too many requests', () => problem(429)],
    ['the first one still runs', () => problem(503, 'request-in-progress')],
  ])('repeats the same request when %s', async (_name, first) => {
    phone.api.on('post', BOOK, () => {
      if (phone.api.calls.length === 1) return first();
      phone.api.bookings = [PENDING];
      return PENDING;
    });
    await open(FORM);
    await press('Enviar pedido');
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    await press('Enviar pedido');
    await screen.findByText(/^Pedido enviado\. /);
    const [one, two] = phone.api.calls;
    expect(two).toEqual(one);
  });

  it('never asks for another way when the first one was accepted meanwhile', async () => {
    phone.api.on('post', BOOK, () => {
      phone.api.rides = [ridesFor(WORSHIP, { bookings: [booking({ offer_id: id(99) })] })];
      return HttpResponse.error();
    });
    await open(FORM);
    await button('Enviar pedido');
    await userEvent.press(radio(/^Ida,/));
    await press('Enviar pedido');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Enviar pedido' })).toBeDisabled(),
    );
    expect(phone.api.calls).toMatchObject([{ body: { direction: 'to_event' } }]);
  });

  it('is a new request after a refusal', async () => {
    phone.api.on('post', BOOK, () => problem(409, 'offer-full'));
    await open(FORM);
    await press('Enviar pedido');
    await screen.findByRole('alert');
    await press('Enviar pedido');
    await waitFor(() => expect(phone.api.calls).toHaveLength(2));
    expect(phone.api.calls[0]?.key).not.toBe(phone.api.calls[1]?.key);
  });

  it('sends nothing without a connection', async () => {
    await open(FORM);
    await button('Enviar pedido');
    await online(false);
    expect(await button('Enviar pedido')).toBeDisabled();
  });
});

it.each([390, 320])('has room for large text on a %i dp screen', async (width) => {
  phone.api.rides = [ridesFor(WORSHIP, { requests: [request({ direction: 'to_event' })] })];
  await open(OFFER);
  await button('Pedir lugar');
  await expectRoomForLargeText(width);
  await press('Pedir lugar');
  await button('Enviar pedido');
  await settle();
  await expectRoomForLargeText(width);
});
