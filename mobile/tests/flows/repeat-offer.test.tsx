import { logEvent } from '@react-native-firebase/analytics';
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { http, HttpResponse } from 'msw';

import type { EventRead, EventRides, OfferRead } from '@/api/generated/model';

import {
  asPassenger,
  button,
  expectRoomForLargeText,
  heading,
  held,
  measured,
  online,
  open,
  press,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, event, id, offer, ridesFor } from '../support/rides';
import { problem, server, url } from '../support/server';

const phone = asPassenger();
const REPEAT = '/api/v1/offers/:id/repeat';

const DONE = event(4, '2026-12-13');
const PRAYER = event(2, '2027-01-06', {
  title: 'Reunião de oração',
  starts_at: '2027-01-06T19:30:00-03:00',
  ends_at: '2027-01-06T21:00:00-03:00',
});
const OLD = offer({
  id: id(60),
  event_id: DONE.id,
  status: 'completed',
  departure_at: '2026-12-13T08:15:00-03:00',
  seats_taken: 1,
  notes: 'Passo pela praça',
  bookings: [
    booking({
      id: id(61),
      role: 'driver',
      status: 'completed',
      counterpart: { first_name: 'José', tile: 21 },
    }),
  ],
});
const PAGE = `/offer/${OLD.id}/repeat`;
const WORSHIP_OPTION = /^Culto de Domingo · Domingo, 10 de jan\. · 9h/;
const PRAYER_OPTION = /^Reunião de oração · Quarta, 6 de jan\. · 19h30/;

const have = (changes: Partial<OfferRead> = {}, ...others: EventRides[]) => {
  phone.api.rides = [ridesFor(DONE, { offers: [{ ...OLD, ...changes }] }), ...others];
};
const eventsAre = (...events: EventRead[]) =>
  server.use(
    http.get(url('/api/v1/events'), () => HttpResponse.json({ items: events, next_cursor: null })),
  );
const NEW = offer({ notes: 'Passo pela praça' });
const answersWith = (made: OfferRead = NEW, of: EventRead = WORSHIP) =>
  phone.api.on('post', REPEAT, () => {
    phone.api.rides = [...phone.api.rides, ridesFor(of, { offers: [made] })];
    return HttpResponse.json(made, { status: 201 });
  });
const option = (name: RegExp) => screen.findByRole('radio', { name });
const choose = async (name: RegExp) => userEvent.press(await option(name));

beforeEach(() => {
  have();
  eventsAre(WORSHIP, PRAYER);
});

it('goes from "Anteriores" to the new offer', async () => {
  answersWith();
  const view = await open('/my-rides');
  const stop = await measured();
  await userEvent.press(await screen.findByRole('radio', { name: /^Anteriores/ }));
  await press(/^Repetir esta oferta: Culto de Domingo, /);
  await heading('Repetir oferta');
  expect(view.getPathname()).toBe(PAGE);
  // The next one first, and none is chosen for me.
  const options = await screen.findAllByRole('radio', { name: / · / });
  expect(options.map(({ props }) => props.accessibilityLabel as string)).toEqual([
    expect.stringMatching(PRAYER_OPTION),
    expect.stringMatching(WORSHIP_OPTION),
  ]);
  for (const one of options) expect(one).not.toBeChecked();
  await choose(WORSHIP_OPTION);
  await press('Oferecer para este evento');
  expect(await screen.findByText(/^Sua oferta está no ar\. /)).toBeOnTheScreen();
  expect(view.getPathname()).toBe(`/offer/${NEW.id}/manage`);
  expect(phone.api.calls).toEqual([
    {
      method: 'post',
      path: `/api/v1/offers/${OLD.id}/repeat`,
      key: expect.stringMatching(/^[\da-f-]{36}$/) as string,
      body: { event_id: WORSHIP.id },
    },
  ]);
  expect(logEvent).toHaveBeenCalledWith(expect.anything(), 'offer_created', {
    direction: 'round_trip',
    seats_bucket: '3+',
  });
  await stop();
});

it('starts at an offer that is still on, too', async () => {
  have({}, ridesFor(WORSHIP, { offers: [NEW] }));
  const view = await open(`/offer/${NEW.id}/manage`);
  await press('Repetir em outro evento');
  await heading('Repetir oferta');
  expect(view.getPathname()).toBe(`/offer/${NEW.id}/repeat`);
  expect(await option(PRAYER_OPTION)).toBeOnTheScreen();
  expect(screen.queryByRole('radio', { name: WORSHIP_OPTION })).toBeNull();
});

describe('what is copied', () => {
  it('is said before, with the time for the chosen event, and names nobody', async () => {
    await open(PAGE);
    await heading('O que vai para a nova oferta');
    expect(screen.getByText('Ida e volta · Sai às 8h15')).toBeOnTheScreen();
    expect(screen.getByText('3 lugares')).toBeOnTheScreen();
    expect(screen.getByText('Carro: Gol prata')).toBeOnTheScreen();
    expect(screen.getByText('Saída da mesma região')).toBeOnTheScreen();
    expect(screen.getByText('Observações: Passo pela praça')).toBeOnTheScreen();
    expect(screen.getByText(/^Os passageiros não são copiados/)).toBeOnTheScreen();
    expect(texts().join()).not.toMatch(/José|-10\.|-20\./);
    await choose(PRAYER_OPTION);
    expect(screen.getByText('Ida e volta · Sai às 18h45')).toBeOnTheScreen();
  });

  it('leaves out notes that a coordinator hid', async () => {
    have({ notes_hidden: true });
    await open(PAGE);
    expect(await screen.findByText(/observações ocultadas pela coordenação/)).toBeOnTheScreen();
    expect(screen.queryByText(/Passo pela praça/)).toBeNull();
  });

  it('has no time for the way back alone', async () => {
    have({ direction: 'from_event', departure_at: DONE.ends_at });
    await open(PAGE);
    await choose(PRAYER_OPTION);
    expect(screen.getByText('Volta · Após o encontro')).toBeOnTheScreen();
    expect(screen.queryByText(/^O horário acompanha/)).toBeNull();
    expect(await button('Oferecer para este evento')).toBeEnabled();
  });

  it('says the day when the copy leaves on the day before', async () => {
    have({ departure_at: '2026-12-12T20:00:00-03:00' });
    await open(PAGE);
    await choose(WORSHIP_OPTION);
    expect(screen.getByText('Saída: sábado, 9 de jan.')).toBeOnTheScreen();
  });
});

describe('the events', () => {
  it('are only those that I have no ride for on the same way', async () => {
    have({}, ridesFor(WORSHIP, { bookings: [booking({ direction: 'from_event' })] }));
    await open(PAGE);
    expect(await option(PRAYER_OPTION)).toBeOnTheScreen();
    expect(screen.queryByRole('radio', { name: WORSHIP_OPTION })).toBeNull();
    expect(screen.getByText(/^Os eventos em que você já tem carona/)).toBeOnTheScreen();
  });

  it('keep one where I only have the other way', async () => {
    have(
      { direction: 'to_event' },
      ridesFor(WORSHIP, { bookings: [booking({ direction: 'from_event' })] }),
    );
    await open(PAGE);
    expect(await option(WORSHIP_OPTION)).toBeOnTheScreen();
  });

  it('can all be taken', async () => {
    eventsAre(WORSHIP);
    have({}, ridesFor(WORSHIP, { offers: [NEW] }));
    await open(PAGE);
    expect(await screen.findByText(/em todos os próximos eventos\.$/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Oferecer para este evento' })).toBeNull();
  });

  it('can be none, also when the list still has one that is over', async () => {
    eventsAre(DONE);
    await open(PAGE);
    expect(await screen.findByText(/^Nenhum evento marcado por enquanto/)).toBeOnTheScreen();
  });

  it('must be chosen first', async () => {
    await open(PAGE);
    await press('Oferecer para este evento');
    expect(screen.getByText('Escolha um evento.')).toBeOnTheScreen();
    expect(phone.api.calls).toEqual([]);
    await choose(PRAYER_OPTION);
    expect(screen.queryByText('Escolha um evento.')).toBeNull();
  });
});

describe('a time that cannot be', () => {
  it('leads to the form instead', async () => {
    // Two hours into a long event, which the prayer meeting is not.
    have({ departure_at: '2026-12-13T11:00:00-03:00' });
    const view = await open(PAGE);
    await choose(PRAYER_OPTION);
    expect(
      screen.getByText(
        'A saída seria quarta, 6 de jan., 21h30, e esse horário não serve para este evento.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Oferecer para este evento' })).toBeNull();
    await press('Oferecer com outro horário');
    await waitFor(() => expect(view.getPathname()).toBe('/offer/new'));
    expect(view.getSearchParams()).toMatchObject({ event: PRAYER.id });
  });

  it('is also one that has passed', async () => {
    jest.setSystemTime(new Date('2027-01-06T19:00:00-03:00'));
    await open(PAGE);
    await choose(PRAYER_OPTION);
    expect(screen.getByText(/^A saída seria quarta/)).toBeOnTheScreen();
  });
});

describe('sending', () => {
  it('makes one offer of two taps', async () => {
    const answer = held();
    phone.api.on('post', REPEAT, async () => {
      await answer.wait;
      phone.api.rides = [...phone.api.rides, ridesFor(WORSHIP, { offers: [NEW] })];
      return HttpResponse.json(NEW, { status: 201 });
    });
    await open(PAGE);
    await choose(WORSHIP_OPTION);
    await press('Oferecer para este evento');
    await press('Enviando');
    await answer.release();
    expect(await screen.findByText(/^Sua oferta está no ar\. /)).toBeOnTheScreen();
    expect(phone.api.calls).toHaveLength(1);
  });

  it('finds the offer again after a lost answer', async () => {
    let lost = true;
    phone.api.on('post', REPEAT, () => {
      if (!lost) return HttpResponse.json(NEW, { status: 201 });
      lost = false;
      phone.api.rides = [...phone.api.rides, ridesFor(WORSHIP, { offers: [NEW] })];
      return HttpResponse.error();
    });
    await open(PAGE);
    await choose(WORSHIP_OPTION);
    await press('Oferecer para este evento');
    expect(await screen.findByText(/^Sem conexão com a internet\./)).toBeOnTheScreen();
    await settle();
    await press('Oferecer para este evento');
    expect(await screen.findByText(/^Sua oferta está no ar\. /)).toBeOnTheScreen();
    const [first, second] = phone.api.calls;
    expect(second).toEqual(first);
  });

  it.each([
    [409, 'role-conflict', /^Você já está combinado para este trajeto/],
    [409, 'event-closed', /^Este evento foi cancelado ou já terminou\./],
    [422, 'invalid-departure', /^Este horário de saída não combina/],
    [404, 'offer-not-found', /^Esta carona não está mais disponível\./],
  ])('says why it was refused: %i %s', async (status, type, text) => {
    phone.api.on('post', REPEAT, () => problem(status, type));
    const view = await open(PAGE);
    await choose(WORSHIP_OPTION);
    await press('Oferecer para este evento');
    expect(await screen.findByText(text)).toBeOnTheScreen();
    await settle();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(view.getPathname()).toBe(PAGE);
    // It says nothing about another event.
    await choose(PRAYER_OPTION);
    expect(screen.queryByText(text)).toBeNull();
  });

  it('names my seat when I got one in the meantime', async () => {
    phone.api.on('post', REPEAT, () => {
      phone.api.rides = [...phone.api.rides, ridesFor(WORSHIP, { bookings: [booking()] })];
      return problem(409, 'role-conflict');
    });
    await open(PAGE);
    await choose(WORSHIP_OPTION);
    await press('Oferecer para este evento');
    expect(
      await screen.findByText(/^Você já tem carona confirmada para a ida deste evento\./),
    ).toBeOnTheScreen();
  });
});

describe('without what it needs', () => {
  it('asks for a connection', async () => {
    await online(false);
    await open(PAGE);
    expect(await screen.findByText('Conecte-se para ver esta oferta.')).toBeOnTheScreen();
  });

  it('keeps the page when the connection goes, and sends nothing', async () => {
    await open(PAGE);
    await choose(WORSHIP_OPTION);
    await online(false);
    expect(await button('Oferecer para este evento')).toBeDisabled();
  });

  it.each([PAGE.replace(OLD.id, id(99)), PAGE.replace(OLD.id, 'x')])(
    'says that %s is not mine or not there',
    async (path) => {
      await open(path);
      expect(await screen.findByText('Esta carona não está mais disponível.')).toBeOnTheScreen();
    },
  );

  it('tries again when the events cannot be loaded', async () => {
    server.use(http.get(url('/api/v1/events'), () => problem(500)));
    await open(PAGE);
    expect(await button('Tentar de novo')).toBeOnTheScreen();
    eventsAre(WORSHIP);
    await press('Tentar de novo');
    expect(await option(WORSHIP_OPTION)).toBeOnTheScreen();
  });

  it('goes back to the events when it was opened by itself', async () => {
    const view = await open(PAGE);
    await heading('Repetir oferta');
    await press('Voltar');
    await waitFor(() => expect(view.getPathname()).toBe('/events'));
  });
});

it.each([320, 390])('has room for large text at %i', async (width) => {
  await open(PAGE);
  await choose(PRAYER_OPTION);
  await expectRoomForLargeText(width);
});
