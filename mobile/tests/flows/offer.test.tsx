import { logEvent } from '@react-native-firebase/analytics';
import { act, fireEvent, screen, userEvent, waitFor } from '@testing-library/react-native';
import { http, HttpResponse } from 'msw';

import { getGetEventQueryKey, getGetMeQueryKey } from '@/api/generated/endpoints';
import type { MemberRead, OfferRead } from '@/api/generated/model';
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
  measured,
  moveMapTo,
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
const FORM = `/offer/new?event=${WORSHIP.id}`;
const CREATE = '/api/v1/events/:id/offers';
const MINE = offer();
const EDIT = `/offer/${MINE.id}/edit`;

const radio = (name: RegExp) => screen.getByRole('radio', { name });
const field = (name: string) => screen.getByLabelText(name);
const have = (changes: Partial<OfferRead> = {}) => {
  phone.api.rides = [ridesFor(WORSHIP, { offers: [{ ...MINE, ...changes }] })];
};
const creates = () =>
  phone.api.on('post', CREATE, () => {
    have();
    return HttpResponse.json(MINE, { status: 201 });
  });
const less = () =>
  act(async () =>
    fireEvent(screen.getByLabelText(/^Lugares/), 'accessibilityAction', {
      nativeEvent: { actionName: 'decrement' },
    }),
  );

describe('offering a ride', () => {
  it('starts at the event, and ends at my offer with a message', async () => {
    creates();
    await open(`/event/${WORSHIP.id}`);
    const stop = await measured();
    await press('Ofereço carona');
    await heading('Oferecer carona');
    expect(radio(/^Ida e volta/)).toBeChecked();
    expect(screen.getByLabelText('Horário de saída, 8h15')).toBeOnTheScreen();
    expect(screen.getByText('Saída para a volta: após o encontro')).toBeOnTheScreen();
    await screen.findByLabelText('De onde você sai, Sua região salva');
    expect(screen.getByLabelText('Lugares livres')).toHaveAccessibilityValue({ text: '3' });
    await userEvent.type(field('Carro (modelo e cor)'), ' Gol  prata ');
    await userEvent.type(field('Observações (opcional)'), 'Passo pela praça');
    await press('Oferecer carona');
    expect(await screen.findByText(/^Sua oferta está no ar\. /)).toBeOnTheScreen();
    await heading(WORSHIP.title);
    expect(phone.api.calls).toEqual([
      {
        method: 'post',
        path: `/api/v1/events/${WORSHIP.id}/offers`,
        key: expect.stringMatching(/^[\da-f-]{36}$/) as string,
        body: {
          direction: 'round_trip',
          departure_at: '2027-01-10T11:15:00.000Z',
          seats_total: 3,
          vehicle_description: 'Gol prata',
          notes: 'Passo pela praça',
        },
      },
    ]);
    expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'offer_created', {
      direction: 'round_trip',
      seats_bucket: '3+',
    });
    await stop();
  });

  it('shows how others will see it: no distance, and the region instead of the place', async () => {
    Object.assign(getEnv(), { mapsEnabled: true });
    try {
      creates();
      await open(FORM);
      await heading('Como os outros vão ver');
      await waitFor(() => expect(drawn('MapCircle')).toHaveLength(1));
      expect(texts().join()).not.toMatch(/km/);
      await press('Usar outro lugar');
      await moveMapTo(EXACT);
      await press('Confirmar este lugar');
      expect(screen.getByLabelText(/^De onde você sai, O lugar que/)).toBeOnTheScreen();
      const [circle] = drawn('MapCircle');
      expect(circle?.props.center).toEqual({ latitude: AREA.lat, longitude: AREA.lng });
      expect(texts().join()).not.toContain(String(EXACT.lat));
      await userEvent.type(field('Carro (modelo e cor)'), 'Gol prata');
      await press('Oferecer carona');
      await screen.findByText(/^Sua oferta está no ar\. /);
      expect(phone.api.calls).toMatchObject([{ body: { origin_point: EXACT } }]);
    } finally {
      Object.assign(getEnv(), { mapsEnabled: false });
    }
  });

  it('says my first name only, and the privacy note right above the action', async () => {
    await open(FORM);
    await button('Oferecer carona');
    await act(async () =>
      queryClient.setQueryData(
        getGetMeQueryKey(),
        (old: MemberRead | undefined) => old && { ...old, name: 'Ana Souza' },
      ),
    );
    expect(await screen.findByText('Ana')).toBeOnTheScreen();
    expect(screen.queryByText(/Souza/)).toBeNull();
    const read = texts();
    expect(read[read.lastIndexOf('Oferecer carona') - 1]).toBe(
      'Quem tiver lugar confirmado vê seu nome, telefone e carro. Seu endereço de saída nunca é mostrado.',
    );
  });

  it('takes another time, and refuses one that cannot be', async () => {
    creates();
    await open(FORM);
    await press('Mudar o horário de saída');
    await userEvent.type(field('Carro (modelo e cor)'), 'Gol');
    const hour = field('Horário de saída, Hora');
    await userEvent.clear(hour);
    await userEvent.type(hour, '14');
    await press('Oferecer carona');
    expect(screen.getByText(/^Este horário de saída não combina/)).toBeOnTheScreen();
    expect(screen.getByText('Confira os campos marcados.')).toBeOnTheScreen();
    expect(phone.api.calls).toEqual([]);
    await userEvent.clear(hour);
    await userEvent.type(hour, '7');
    await press('Oferecer carona');
    await waitFor(() =>
      expect(phone.api.calls).toMatchObject([
        { body: { departure_at: '2027-01-10T10:15:00.000Z' } },
      ]),
    );
  });

  it('follows an event that is moved while the form is open', async () => {
    creates();
    await open(FORM);
    await screen.findByLabelText('Horário de saída, 8h15');
    const moved = {
      ...WORSHIP,
      starts_at: '2027-01-10T19:00:00-03:00',
      ends_at: '2027-01-10T21:00:00-03:00',
    };
    await act(async () => queryClient.setQueryData(getGetEventQueryKey(WORSHIP.id), moved));
    expect(await screen.findByLabelText('Horário de saída, 18h15')).toBeOnTheScreen();
  });

  it('opens my offer also when the rides cannot be read again', async () => {
    phone.api.on('post', CREATE, () => {
      server.use(http.get(url('/api/v1/me/rides'), () => problem(500)));
      return HttpResponse.json(MINE, { status: 201 });
    });
    await open(FORM);
    await button('Oferecer carona');
    await userEvent.type(field('Carro (modelo e cor)'), 'Gol');
    await press('Oferecer carona');
    expect(await screen.findByText(/^Sua oferta está no ar\. /)).toBeOnTheScreen();
    expect(screen.getByText('0 de 3 lugares ocupados')).toBeOnTheScreen();
  });

  it('asks for no time on the way back alone', async () => {
    creates();
    await open(FORM);
    await button('Oferecer carona');
    await userEvent.press(radio(/^Volta/));
    expect(screen.queryByLabelText(/^Horário de saída/)).toBeNull();
    await userEvent.type(field('Carro (modelo e cor)'), 'Gol');
    await press('Oferecer carona');
    await waitFor(() =>
      expect(phone.api.calls).toMatchObject([
        { body: { direction: 'from_event', departure_at: '2027-01-10T14:30:00.000Z' } },
      ]),
    );
  });

  it('needs a car and a place', async () => {
    phone.api.area = null;
    await open(FORM);
    await screen.findByText('Nenhum lugar escolhido');
    await press('Oferecer carona');
    expect(screen.getByText('Escolha de onde você sai.')).toBeOnTheScreen();
    expect(screen.getByText('Escreva o modelo e a cor do carro.')).toBeOnTheScreen();
    expect(phone.api.calls).toEqual([]);
  });

  it('says which booking is in the way when I got a seat meanwhile', async () => {
    phone.api.on('post', CREATE, () => {
      phone.api.rides = [ridesFor(WORSHIP, { bookings: [booking()] })];
      return problem(409, 'role-conflict');
    });
    await open(FORM);
    await button('Oferecer carona');
    await userEvent.type(field('Carro (modelo e cor)'), 'Gol');
    await press('Oferecer carona');
    expect(
      await screen.findByText(
        'Você já tem carona confirmada para a ida deste evento. Para oferecer carona na ida, cancele essa reserva antes.',
      ),
    ).toBeOnTheScreen();
    expect(field('Carro (modelo e cor)')).toHaveDisplayValue('Gol');
  });

  it('offers only the way that is left', async () => {
    phone.api.rides = [ridesFor(WORSHIP, { bookings: [booking()] })];
    await open(FORM);
    await button('Oferecer carona');
    expect(radio(/^Volta/)).toBeChecked();
    expect(radio(/^Ida,/)).toBeDisabled();
  });

  it('sends one offer for a double tap, and the same one after a lost answer', async () => {
    const answer = held();
    phone.api.on('post', CREATE, async () => {
      if (phone.api.calls.length > 1) return MINE;
      await answer.wait;
      return HttpResponse.error();
    });
    await open(FORM);
    const send = await button('Oferecer carona');
    await userEvent.type(field('Carro (modelo e cor)'), 'Gol');
    const tap = () =>
      (send.props as { onClick: (event: object) => void }).onClick({
        nativeEvent: {},
        persist: () => undefined,
      });
    await act(async () => {
      tap();
      tap();
    });
    await waitFor(() => expect(phone.api.calls).toHaveLength(1));
    await answer.release();
    await screen.findByRole('alert');
    await press('Oferecer carona');
    await waitFor(() => expect(phone.api.calls).toHaveLength(2));
    expect(phone.api.calls[1]).toEqual(phone.api.calls[0]);
  });

  it('cannot be sent without a connection, and not for a broken link', async () => {
    await open(FORM);
    await button('Oferecer carona');
    await online(false);
    expect(await button('Oferecer carona')).toBeDisabled();
    await online(true);
    await screen.unmount();
    await open('/offer/new?event=nothing');
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
  });
});

describe('changing my offer', () => {
  const RIDER = booking({
    id: id(80),
    role: 'driver',
    seats: 2,
    counterpart: { first_name: 'Lúcia', tile: 9 },
  });
  const changes = () =>
    phone.api.on('patch', '/api/v1/offers/:id', ({ body }) => {
      have({ ...(body as Partial<OfferRead>) });
      return { ...MINE, ...(body as object) };
    });

  it('sends only what is different, and goes back to my offer', async () => {
    have({ notes: 'Saio cedo' });
    changes();
    await open(`/offer/${MINE.id}/manage`);
    await press('Editar oferta');
    await heading('Editar oferta');
    expect(field('Carro (modelo e cor)')).toHaveDisplayValue('Gol prata');
    expect(
      screen.getByLabelText('De onde você sai, O lugar que você já escolheu'),
    ).toBeOnTheScreen();
    await userEvent.clear(field('Observações (opcional)'));
    await less();
    await press('Salvar mudanças');
    expect(await screen.findByText('Oferta atualizada.')).toBeOnTheScreen();
    expect(phone.api.calls).toMatchObject([{ method: 'patch' }]);
    expect(phone.api.calls[0]?.body).toEqual({ seats_total: 2, notes: null });
    await press('Voltar');
    // The form is not behind it any more.
    expect(screen.queryByRole('header', { name: 'Editar oferta' })).toBeNull();
  });

  it('sends nothing when nothing changed', async () => {
    have();
    await open(`/offer/${MINE.id}/manage`);
    await press('Editar oferta');
    await press('Salvar mudanças');
    expect(await button('Editar oferta')).toBeOnTheScreen();
    expect(phone.api.calls).toEqual([]);
  });

  it('never goes below the confirmed people, and tells who will hear of a new time', async () => {
    have({ bookings: [RIDER], seats_taken: 2 });
    changes();
    await open(EDIT);
    await button('Salvar mudanças');
    const moved = /^Os passageiros confirmados serão avisados da mudança/;
    expect(screen.queryByText(moved)).toBeNull();
    await less();
    await less();
    expect(screen.getByLabelText('Lugares oferecidos')).toHaveAccessibilityValue({
      text: '2. Mínimo.',
    });
    expect(
      screen.getByText('Você já confirmou 2 pessoas. Para reduzir, cancele uma reserva antes.'),
    ).toBeOnTheScreen();
    // Lúcia counts on the way there.
    expect(radio(/^Volta/)).toBeDisabled();
    expect(screen.queryByText(moved)).toBeNull();
    await press('Mudar o horário de saída');
    const minute = field('Horário de saída, Minuto');
    await userEvent.clear(minute);
    await userEvent.type(minute, '30');
    expect(screen.getByText(moved)).toBeOnTheScreen();
    await press('Salvar mudanças');
    await waitFor(() =>
      expect(phone.api.calls[0]?.body).toEqual({
        seats_total: 2,
        departure_at: '2027-01-10T11:30:00.000Z',
      }),
    );
  });

  it('tells it for a new place too, and takes the place back', async () => {
    Object.assign(getEnv(), { mapsEnabled: true });
    try {
      have({ bookings: [RIDER], seats_taken: 2 });
      await open(EDIT);
      await press('Usar outro lugar');
      await moveMapTo(EXACT);
      await press('Confirmar este lugar');
      expect(screen.getByText(/^Os passageiros confirmados serão avisados/)).toBeOnTheScreen();
      await press('Manter o lugar de antes');
      expect(screen.queryByText(/^Os passageiros confirmados serão avisados/)).toBeNull();
    } finally {
      Object.assign(getEnv(), { mapsEnabled: false });
    }
  });

  it('sends back nothing that changed elsewhere while the form was open', async () => {
    have();
    changes();
    await open(EDIT);
    await button('Salvar mudanças');
    have({ departure_at: '2027-01-10T08:30:00-03:00', seats_total: 5 });
    await act(async () => queryClient.invalidateQueries());
    await userEvent.type(field('Carro (modelo e cor)'), ' novo');
    await press('Salvar mudanças');
    await waitFor(() =>
      expect(phone.api.calls[0]?.body).toEqual({ vehicle_description: 'Gol prata novo' }),
    );
  });

  it('can take a change back whose answer was lost', async () => {
    have();
    phone.api.on('patch', '/api/v1/offers/:id', () =>
      phone.api.calls.length === 1 ? HttpResponse.error() : MINE,
    );
    await open(EDIT);
    await button('Salvar mudanças');
    await less();
    await press('Salvar mudanças');
    await screen.findByRole('alert');
    await act(async () =>
      fireEvent(screen.getByLabelText(/^Lugares/), 'accessibilityAction', {
        nativeEvent: { actionName: 'increment' },
      }),
    );
    await press('Salvar mudanças');
    await waitFor(() =>
      expect(phone.api.calls.map(({ body }) => body)).toEqual([
        { seats_total: 2 },
        { seats_total: 3 },
      ]),
    );
  });

  it('says the date of a ride that leaves on another day', async () => {
    have({ departure_at: '2027-01-09T22:00:00-03:00' });
    await open(EDIT);
    expect(await screen.findByText('Saída: sábado, 9 de jan.')).toBeOnTheScreen();
  });

  it.each([true, false])('says when a coordinator hid my notes: %s', async (notes_hidden) => {
    have({ notes: 'Tenho cadeirinha', notes_hidden });
    await open(EDIT);
    await button('Salvar mudanças');
    expect(screen.queryAllByText(/^A coordenação ocultou suas observações/)).toHaveLength(
      notes_hidden ? 1 : 0,
    );
  });

  it('proposes a new time when the event moved to another day', async () => {
    have({ departure_at: '2027-01-08T08:15:00-03:00' });
    changes();
    await open(EDIT);
    expect(await screen.findByText(/^O evento mudou de data ou de horário/)).toBeOnTheScreen();
    await press('Salvar mudanças');
    await waitFor(() =>
      expect(phone.api.calls[0]?.body).toEqual({ departure_at: '2027-01-10T11:15:00.000Z' }),
    );
  });

  it('marks a wrong time that still has the focus', async () => {
    have();
    await open(EDIT);
    await press('Mudar o horário de saída');
    await act(async () => fireEvent.changeText(field('Horário de saída, Hora'), '25'));
    await press('Salvar mudanças');
    expect(screen.getByText(/^Este horário de saída não combina/)).toBeOnTheScreen();
    expect(phone.api.calls).toEqual([]);
  });

  it('says what the API refuses', async () => {
    have();
    phone.api.on('patch', '/api/v1/offers/:id', () => problem(409, 'seats-below-accepted'));
    await open(EDIT);
    await button('Salvar mudanças');
    await less();
    await press('Salvar mudanças');
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Você já confirmou mais pessoas/);
  });

  it('is closed once the ride has left', async () => {
    jest.setSystemTime(new Date('2027-01-10T08:20:00-03:00'));
    have();
    await open(EDIT);
    expect(await screen.findByRole('alert')).toHaveTextContent(/já passou/);
    expect(screen.queryByRole('button', { name: 'Salvar mudanças' })).toBeNull();
  });
});

it.each([390, 320])('has room for large text on a %i dp screen', async (width) => {
  await open(FORM);
  await press('Mudar o horário de saída');
  await press('Oferecer carona');
  await settle();
  await expectRoomForLargeText(width);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
});
