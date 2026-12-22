import AsyncStorage from '@react-native-async-storage/async-storage';
import { logEvent } from '@react-native-firebase/analytics';
import { focusManager } from '@tanstack/react-query';
import { persistQueryClientSave } from '@tanstack/react-query-persist-client';
import * as Sentry from '@sentry/react-native';
import { act, screen, userEvent } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { http, HttpResponse } from 'msw';
import { router } from 'expo-router';
import { AccessibilityInfo, Linking, ScrollView } from 'react-native';

import { getListMyRidesQueryKey } from '@/api/generated/endpoints';
import type { BlockRead, BookingRead, OfferRead } from '@/api/generated/model';
import { queryClient } from '@/lib/query/client';
import { persistOptionsFor } from '@/lib/query/persistence';

import {
  asPassenger,
  button,
  expectRoomForLargeText,
  heading,
  held,
  later,
  measured,
  nearby,
  nearbyRequest,
  online,
  open,
  press,
  REVEAL,
  REVEAL_TO_DRIVER,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, id, offer, ridesFor } from '../support/rides';
import { MEMBER_ID, problem, server, url } from '../support/server';

const phone = asPassenger();
const RIDE = booking({ id: id(80) });
const PAGE = `/booking/${RIDE.id}`;
const EVENT = `/event/${WORSHIP.id}`;
const NUMBER = '(11) 98765-4321';
const GONE = 'Esta carona não está mais disponível.';

const LUCIA = booking({
  id: id(81),
  role: 'driver',
  direction: 'round_trip',
  counterpart: { first_name: 'Lúcia', tile: 9 },
});
const JOSE = booking({
  id: id(82),
  role: 'driver',
  status: 'pending',
  counterpart: { first_name: 'José', tile: 21 },
});
const MINE = offer({ seats_total: 4 });
const MANAGE = `/offer/${MINE.id}/manage`;

const ride = (...bookings: BookingRead[]) => {
  phone.api.bookings = bookings;
  phone.api.rides = [ridesFor(WORSHIP, { bookings })];
};
const drive = (bookings: BookingRead[], changes: Partial<OfferRead> = {}) => {
  const seats_taken = bookings
    .filter(({ status }) => status === 'accepted')
    .reduce((sum, { seats }) => sum + seats, 0);
  phone.api.reveal = REVEAL_TO_DRIVER;
  phone.api.bookings = bookings;
  phone.api.rides = [
    ridesFor(WORSHIP, { offers: [{ ...MINE, bookings, seats_taken, ...changes }] }),
  ];
};
const noContent = () => new HttpResponse(null, { status: 204 });
const answers = (what: 'reports' | 'block' | 'no-show', answer: () => Response = noContent) =>
  phone.api.on('post', `/api/v1/bookings/:id/${what}`, answer);
const choose = async (reason: string) =>
  userEvent.press(await screen.findByRole('radio', { name: new RegExp(`^${reason},`) }));
const memory = () =>
  JSON.stringify([
    queryClient
      .getQueryCache()
      .getAll()
      .map(({ queryKey, state }) => [queryKey, state.data ?? null]),
    queryClient
      .getMutationCache()
      .getAll()
      .map(({ state }) => state),
  ]);

beforeEach(() => {
  ride(RIDE);
  focusManager.setFocused(true);
});
afterEach(() => focusManager.setFocused(undefined));

describe('S-70, reporting', () => {
  it('sends the reason and the words, once, and offers the block', async () => {
    answers('reports');
    await open(PAGE);
    await press('Denunciar: Marcos');
    await heading('O que aconteceu?');
    expect(screen.getAllByRole('radio').map((one) => String(one.props.accessibilityLabel))).toEqual(
      [
        'Segurança, 1 de 5',
        'Assédio, 2 de 5',
        'Não compareceu, 3 de 5',
        'Conteúdo inadequado, 4 de 5',
        'Outro, 5 de 5',
      ],
    );
    const read = texts();
    expect(read[read.lastIndexOf('Enviar denúncia') - 1]).toBe(
      'Sua denúncia vai só para a coordenação. A pessoa não sabe quem denunciou.',
    );
    await choose('Assédio');
    const field = screen.getByLabelText('Conte o que aconteceu (opcional)');
    expect(field).toHaveProp('maxLength', 1000);
    await act(async () =>
      (field.props as { onChangeText: (text: string) => void }).onChangeText(' Foi\u0007 rude.\n'),
    );
    await press('Enviar denúncia');
    expect(
      await screen.findByText('Denúncia enviada. A coordenação vai analisar.'),
    ).toBeOnTheScreen();
    expect(phone.api.calls).toEqual([
      {
        method: 'post',
        path: `/api/v1/bookings/${RIDE.id}/reports`,
        key: expect.stringMatching(/^[\da-f-]{36}$/) as string,
        body: { reason: 'harassment', details: 'Foi rude.' },
      },
    ]);
    await press('Bloquear também');
    expect(await button('Bloquear Marcos')).toBeOnTheScreen();
    // It took the place of the report: one step back is the booking.
    await press('Voltar');
    expect(await screen.findByText('Seu motorista')).toBeOnTheScreen();
  });

  it('needs a reason, and no words', async () => {
    answers('reports');
    await open(`${PAGE}/report`);
    await press('Enviar denúncia');
    expect(await screen.findByRole('alert')).toHaveTextContent('Escolha o que aconteceu.');
    expect(phone.api.calls).toEqual([]);
    await choose('Outro');
    expect(screen.queryByRole('alert')).toBeNull();
    await press('Enviar denúncia');
    await screen.findByText(/^Denúncia enviada/);
    expect(phone.api.calls[0]?.body).toEqual({ reason: 'other' });
  });

  it('speaks of 190 for safety only, and calls only when it is asked to', async () => {
    const go = jest.spyOn(Linking, 'openURL').mockResolvedValue();
    answers('reports');
    await open(`${PAGE}/report`);
    await choose('Assédio');
    expect(screen.queryByText(/190/)).toBeNull();
    await choose('Segurança');
    const read = texts();
    expect(read).toContain('Se for uma emergência, ligue 190.');
    expect(read.indexOf('Se for uma emergência, ligue 190.')).toBeLessThan(
      read.indexOf('Enviar denúncia'),
    );
    await press('Enviar denúncia');
    await screen.findByText(/^Denúncia enviada/);
    expect(go).not.toHaveBeenCalled();
    await screen.unmount();

    await open(`${PAGE}/report`);
    await choose('Segurança');
    const call = async () =>
      act(async () => {
        const link = screen.getByRole('link', { name: 'Ligar para 190' });
        (link.props as { onClick: (event: object) => void }).onClick({ persist: () => undefined });
      });
    await call();
    expect(go.mock.calls).toEqual([['tel:190']]);
    go.mockRejectedValueOnce(new Error('no phone'));
    await call();
    expect(await screen.findByText(/^Não conseguimos abrir o telefone\./)).toBeOnTheScreen();
  });

  it('keeps the words after a failure, and repeats the same report', async () => {
    answers('reports', () => (phone.api.calls.length === 1 ? HttpResponse.error() : noContent()));
    await open(`${PAGE}/report`);
    await choose('Outro');
    await userEvent.type(screen.getByLabelText(/^Conte o que/), 'Texto meu');
    await press('Enviar denúncia');
    expect(await screen.findByText(/^Sem conexão com a internet\./)).toBeOnTheScreen();
    await press('Enviar denúncia');
    await screen.findByText(/^Denúncia enviada/);
    expect(phone.api.calls[1]).toEqual(phone.api.calls[0]);
  });

  it.each([
    [() => problem(429, 'report-limit'), /^Você já enviou muitas denúncias hoje\./],
    [() => problem(404, 'booking-not-found'), GONE],
  ])('says why it was refused: %#', async (answer, text) => {
    answers('reports', answer);
    await open(`${PAGE}/report`);
    await choose('Outro');
    await press('Enviar denúncia');
    expect(await screen.findByText(text)).toBeOnTheScreen();
  });

  it.each<Partial<BookingRead>>([
    { status: 'completed' },
    { status: 'cancelled_by_driver' },
    { status: 'pending', initiated_by: 'driver' },
    { counterpart: { first_name: null, tile: 66 } },
  ])('can be reached from a booking in any state: %j', async (changes) => {
    ride({ ...RIDE, ...changes });
    await open(PAGE);
    expect(await button(/^Denunciar: /)).toBeOnTheScreen();
    expect(await button(/^Bloquear: /)).toBeOnTheScreen();
  });

  it('needs a connection', async () => {
    await online(false);
    await open(`${PAGE}/report`);
    expect(await screen.findByText('Conecte-se para denunciar.')).toBeOnTheScreen();
  });
});

describe('S-71, blocking', () => {
  it('explains what it does, and takes the person off everything at once', async () => {
    // The API ends the ride a moment later, and until then it still answers as before.
    const other = { ...RIDE, id: id(83), direction: 'from_event' as const, offer_id: id(84) };
    ride({ ...RIDE, direction: 'to_event' }, other);
    phone.api.offers = [nearby(60), nearby(61, { driver: { first_name: 'Helena', tile: 5 } })];
    answers('block', () => {
      phone.api.offers = phone.api.offers.slice(1);
      return noContent();
    });
    await open(EVENT);
    await userEvent.press(
      (await screen.findAllByRole('button', { name: /^Reserva com Marcos/ }))[0]!,
    );
    await screen.findByText(NUMBER);
    await press('Bloquear: Marcos');
    expect(
      await screen.findByText('Vocês não vão mais ver as caronas um do outro.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Caronas marcadas entre vocês serão canceladas.')).toBeOnTheScreen();
    expect(screen.getByText('A pessoa não é avisada de que foi você.')).toBeOnTheScreen();
    expect(phone.api.calls).toEqual([]);
    const searches = phone.api.searches.length;

    await press('Bloquear Marcos');
    await heading('Caronas oferecidas');
    await screen.findByRole('button', { name: /^Helena/ });
    await settle();
    expect(screen.queryByText(/Marcos/)).toBeNull();
    expect(texts().join()).not.toContain('Marcos');
    // Gone from the memory too, and the contact was not asked for again.
    expect(memory()).not.toContain(REVEAL.phone);
    expect(phone.api.reveals).toBe(1);
    expect(phone.api.searches.length).toBeGreaterThan(searches);
    expect(phone.api.calls.map(({ path }) => path)).toEqual([`/api/v1/bookings/${RIDE.id}/block`]);

    // Read again, still before the API has ended the bookings.
    await act(async () => queryClient.invalidateQueries());
    await settle();
    expect(screen.queryByText(/Marcos/)).toBeNull();
  });

  it('does not show the ride as active when its page is opened again', async () => {
    answers('block');
    await open(EVENT);
    await press(/^Reserva com Marcos/);
    await press('Bloquear: Marcos');
    await press('Bloquear Marcos');
    await heading('Caronas oferecidas');
    await screen.unmount();
    const { reveals } = phone.api;
    jest.setSystemTime(Date.now() + 60_000);
    await open(PAGE);
    expect(await screen.findByText('Cancelado por você')).toBeOnTheScreen();
    await settle();
    expect(screen.queryByText(NUMBER)).toBeNull();
    expect(phone.api.reveals).toBe(reveals);
    expect(screen.queryByRole('button', { name: /^Cancelar/ })).toBeNull();
  });

  it('empties a page of the booking that is still open below', async () => {
    drive([LUCIA, JOSE]);
    answers('block');
    await open(`/booking/${LUCIA.id}`);
    await press('Ver minha oferta');
    await screen.findByText('(11) 91234-5678');
    await press('Mais opções: Lúcia');
    await press('Bloquear: Lúcia');
    await press('Bloquear Lúcia');
    // Back on my offer, without her and with her seat free again.
    await screen.findByText('0 de 4 lugares ocupados');
    await settle();
    expect(screen.queryByText('Lúcia')).toBeNull();
    expect(screen.getByText('José')).toBeOnTheScreen();
    expect(memory()).not.toContain(REVEAL_TO_DRIVER.phone);
    await press('Voltar');
    expect(await screen.findByText(GONE)).toBeOnTheScreen();
    expect(screen.queryByText('Lúcia')).toBeNull();
  });

  it('goes past the offer of that person to the list', async () => {
    phone.api.offers = [nearby(51)];
    answers('block');
    await open(EVENT);
    await press(/^Marcos, /);
    await press('Ver minha reserva');
    await press('Bloquear: Marcos');
    await press('Bloquear Marcos');
    expect(await heading('Caronas oferecidas')).toBeOnTheScreen();
    await settle();
    expect(screen.queryByText(/Marcos/)).toBeNull();
    expect(screen.queryByText(GONE)).toBeNull();
  });

  it('stays on the page until the answer is there', async () => {
    const answer = held();
    phone.api.on('post', '/api/v1/bookings/:id/block', async () => {
      await answer.wait;
      return problem(500);
    });
    await open(PAGE);
    await press('Bloquear: Marcos');
    await press('Bloquear Marcos');
    await press('Voltar');
    await answer.release();
    // Otherwise the member would believe that it was done.
    expect(await screen.findByText(/^Algo deu errado do nosso lado/)).toBeOnTheScreen();
    await press('Voltar');
    expect(await screen.findByText('Seu motorista')).toBeOnTheScreen();
  });

  it('closes no other page when the member left by the way back of the phone', async () => {
    const answer = held();
    phone.api.on('post', '/api/v1/bookings/:id/block', async () => {
      await answer.wait;
      return noContent();
    });
    await open(EVENT);
    await press(/^Reserva com Marcos/);
    await press('Bloquear: Marcos');
    await press('Bloquear Marcos');
    await act(async () => router.back());
    await screen.findByText('Seu motorista');
    await answer.release();
    expect(await screen.findByText(GONE)).toBeOnTheScreen();
    await press('Voltar');
    expect(await heading('Caronas oferecidas')).toBeOnTheScreen();
  });

  it('forgets the contact when the answer was lost', async () => {
    answers('block', () => HttpResponse.error());
    await open(PAGE);
    await screen.findByText(NUMBER);
    server.use(http.get(url('/api/v1/bookings/:id/reveal'), () => problem(404)));
    await press('Bloquear: Marcos');
    await press('Bloquear Marcos');
    await screen.findByText(/^Sem conexão com a internet\./);
    await settle();
    expect(memory()).not.toContain(REVEAL.phone);
    await press('Voltar');
    expect(await screen.findByText('O contato não está disponível agora.')).toBeOnTheScreen();
  });

  it('comes back to my offer after a report as well', async () => {
    drive([LUCIA, JOSE]);
    answers('reports');
    answers('block');
    await open(MANAGE);
    // What went wrong with him before goes away with him.
    phone.api.on('post', '/api/v1/bookings/:id/accept', () => problem(409, 'already-booked'));
    await press('Aceitar: José');
    await screen.findByText(/^Essa pessoa já conseguiu/);
    await press('Mais opções: José');
    await press('Denunciar: José');
    await choose('Outro');
    await press('Enviar denúncia');
    await press('Bloquear também');
    await press('Bloquear José');
    await screen.findByText('1 de 4 lugares ocupados');
    expect(screen.queryByText(/José/)).toBeNull();
    expect(screen.getByText('Lúcia')).toBeOnTheScreen();
  });

  it('takes a person off the requests nearby', async () => {
    drive([JOSE]);
    phone.api.requests = [nearbyRequest(70)];
    const answer = held();
    answers('block');
    await open(EVENT);
    await userEvent.press(await screen.findByRole('radio', { name: /^Pedidos de carona/ }));
    await screen.findByRole('button', { name: /^José/ });
    await press(/^Minha oferta de carona/);
    // The search after the block does not answer yet.
    server.use(
      http.get(url('/api/v1/events/:id/requests/nearby'), async () => {
        await answer.wait;
        return HttpResponse.json({ items: [] });
      }),
    );
    await press('Mais opções: José');
    await press('Bloquear: José');
    await press('Bloquear José');
    await screen.findByText(/^Nenhum pedido por enquanto\./);
    await press('Voltar');
    expect(await screen.findByText('Nenhum pedido perto de você por enquanto.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^José/ })).toBeNull();
    await answer.release();
  });

  it('blocks once for a double tap, and says why it failed', async () => {
    const answer = held();
    phone.api.on('post', '/api/v1/bookings/:id/block', async () => {
      await answer.wait;
      return problem(503, 'rides-busy');
    });
    await open(`${PAGE}/block`);
    const send = await button('Bloquear Marcos');
    const { onClick } = send.props as { onClick: (event: object) => void };
    await act(async () => {
      onClick({ nativeEvent: {}, persist: () => undefined });
      onClick({ nativeEvent: {}, persist: () => undefined });
    });
    await answer.release();
    expect(await screen.findByText(/Espere um pouco/)).toBeOnTheScreen();
    expect(phone.api.calls).toHaveLength(1);
  });

  it('has words for a person who deleted the account', async () => {
    ride({ ...RIDE, counterpart: { first_name: null, tile: 66 } });
    answers('block');
    await open(`${PAGE}/block`);
    await press('Bloquear esta pessoa');
    expect(await heading('Eventos')).toBeOnTheScreen();
  });
});

describe('nobody learns of a block', () => {
  it('reads the same when the API refuses a hidden pair and an unknown booking', async () => {
    const refused = [];
    for (const type of ['booking-not-found', 'offer-not-found', undefined]) {
      phone.api.on('post', '/api/v1/bookings/:id/cancel', () => problem(404, type));
      await open(PAGE);
      await screen.findByText(NUMBER);
      await press('Cancelar reserva');
      await press('Cancelar reserva');
      expect(await screen.findByText(GONE)).toBeOnTheScreen();
      await settle();
      refused.push(texts());
      await screen.unmount();
      queryClient.clear();
    }
    expect(refused[1]).toEqual(refused[0]);
    expect(refused[2]).toEqual(refused[0]);
    for (const page of [id(96), 'x']) {
      for (const path of ['', '/report', '/block']) {
        await open(`/booking/${page}${path}`);
        expect(await screen.findByRole('alert')).toHaveTextContent(GONE);
        expect(texts().join()).not.toMatch(/bloque(ou|ad)|denunciad/i);
        await screen.unmount();
      }
    }
  });

  it('says the same for a first and for a repeated mark, report and block', async () => {
    jest.setSystemTime(new Date('2027-01-10T08:20:00-03:00'));
    for (const what of ['no-show', 'reports', 'block'] as const) answers(what);
    const read = { mark: [] as string[][], report: [] as string[][], block: [] as string[][] };
    await open(PAGE);
    await screen.findByText(NUMBER);
    for (let times = 0; times < 2; times += 1) {
      await press('Não compareceu: Marcos');
      await press('Marcar que Marcos não apareceu');
      await screen.findByText(/^Registro enviado/);
      read.mark.push(texts());
      await later(6_500);
      await press('Denunciar: Marcos');
      await choose('Outro');
      await press('Enviar denúncia');
      await screen.findByText(/^Denúncia enviada/);
      read.report.push(texts());
      await press('Voltar');
      await button('Denunciar: Marcos');
    }
    await screen.unmount();
    for (let times = 0; times < 2; times += 1) {
      await open(`${PAGE}/block`);
      await button('Bloquear Marcos');
      read.block.push(texts());
      await press('Bloquear Marcos');
      await heading('Eventos');
      await settle();
      read.block.push(texts());
      await screen.unmount();
    }
    expect(read.mark[1]).toEqual(read.mark[0]);
    expect(read.report[1]).toEqual(read.report[0]);
    expect(read.block.slice(2)).toEqual(read.block.slice(0, 2));
    expect(phone.api.calls.map(({ path }) => path.split('/').at(-1))).toEqual([
      ...['no-show', 'reports', 'no-show', 'reports', 'block', 'block'],
    ]);
  });
});

describe('"Não compareceu"', () => {
  const at = (time: string) => jest.setSystemTime(new Date(`2027-01-${time}:00-03:00`));

  it.each([
    ['before the departure', '10T08:14', {}, false],
    ['at the departure', '10T08:15', {}, true],
    ['until a day after the end', '11T11:29', {}, true],
    ['later', '11T11:31', {}, false],
    ['when it was never confirmed', '10T08:20', { status: 'pending' }, false],
    ['when it was cancelled', '10T08:20', { status: 'cancelled_by_driver' }, false],
    ['when it is completed', '10T08:20', { status: 'completed' }, false],
  ] as const)('%s', async (_name, time, changes, isThere) => {
    at(time);
    ride({ ...RIDE, ...changes });
    await open(PAGE);
    await button('Denunciar: Marcos');
    const action = screen.queryByRole('button', { name: /^Não compareceu/ });
    if (isThere) expect(action).toBeOnTheScreen();
    else expect(action).toBeNull();
  });

  it('asks on the same page, says who sees it, and leaves no mark behind', async () => {
    at('10T08:20');
    answers('no-show');
    await open(PAGE);
    await screen.findByText(NUMBER);
    const before = texts();
    await press('Não compareceu: Marcos');
    expect(
      screen.getByText('A coordenação acompanha esses registros. Não aparece para outras pessoas.'),
    ).toBeOnTheScreen();
    await press('Agora não');
    expect(phone.api.calls).toEqual([]);
    await press('Não compareceu: Marcos');
    await press('Marcar que Marcos não apareceu');
    expect(await screen.findByText('Registro enviado. Só a coordenação vê.')).toBeOnTheScreen();
    expect(phone.api.calls).toMatchObject([{ path: `/api/v1/bookings/${RIDE.id}/no-show` }]);
    await later(6_500);
    expect(texts()).toEqual(before);
  });

  it('is there for each passenger of my offer, also after the event for a way there', async () => {
    at('10T18:00');
    const oneWay = { ...LUCIA, direction: 'to_event' as const };
    drive([oneWay, JOSE], { direction: 'to_event' });
    const { rides } = phone.api;
    server.use(
      http.get(url('/api/v1/me/rides'), ({ request }) =>
        HttpResponse.json({
          items: new URL(request.url).searchParams.get('past') === 'true' ? rides : [],
          next_cursor: null,
        }),
      ),
    );
    answers('no-show');
    await open(MANAGE);
    await press('Não compareceu: Lúcia');
    await press('Marcar que Lúcia não apareceu');
    expect(await screen.findByText(/^Registro enviado\./)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Não compareceu: José' })).toBeNull();
  });

  it('says why it was refused', async () => {
    at('10T08:20');
    answers('no-show', () => problem(409, 'no-show-too-early'));
    await open(PAGE);
    await press('Não compareceu: Marcos');
    await press('Marcar que Marcos não apareceu');
    expect(await screen.findByText(/^O horário de saída ainda não passou\./)).toBeOnTheScreen();
  });
});

describe('"Bloqueio feito."', () => {
  const DONE = 'Bloqueio feito.';
  let announce: jest.SpyInstance;
  const announced = () => announce.mock.calls.filter(([text]) => text === DONE).length;
  const book = async () => press(/^Reserva com Marcos/);
  const block = async (name = 'Marcos') => {
    await press(`Bloquear: ${name}`);
    await press(`Bloquear ${name}`);
  };
  beforeEach(() => {
    announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    answers('block');
  });
  afterEach(() => announce.mockRestore());

  it.each<[string, string, () => Promise<void>, string, string]>([
    ['the event', EVENT, async () => (await book(), block()), EVENT, 'Caronas oferecidas'],
    [
      'the event, past the offer of that person',
      EVENT,
      async () => {
        await press(/^Marcos, /);
        await press('Ver minha reserva');
        await block();
      },
      EVENT,
      'Caronas oferecidas',
    ],
    [
      'the events',
      '/events',
      async () => (await press('Ver detalhes'), block()),
      '/events',
      'Eventos',
    ],
    [
      'my rides',
      '/my-rides',
      async () => (await press(/^Você vai com Marcos/), block()),
      '/my-rides',
      'Minhas caronas',
    ],
    [
      'the events, with nothing below',
      `${PAGE}/block`,
      () => press('Bloquear Marcos'),
      // The router keeps the address that opened the app, for every page.
      `/events?id=${RIDE.id}`,
      'Eventos',
    ],
    [
      'the event, after a report',
      EVENT,
      async () => {
        answers('reports');
        await book();
        await press('Denunciar: Marcos');
        await choose('Outro');
        await press('Enviar denúncia');
        await press('Bloquear também');
        await press('Bloquear Marcos');
      },
      EVENT,
      'Caronas oferecidas',
    ],
  ])('is said once on %s', async (_name, start, go, path, title) => {
    phone.api.offers = [nearby(51)];
    const view = await open(start);
    await go();
    await heading(title);
    expect(await screen.findAllByText(DONE)).toHaveLength(1);
    await settle();
    expect(texts().filter((text) => text === DONE)).toHaveLength(1);
    expect(texts().join()).not.toContain('Marcos');
    expect(announced()).toBe(1);
    // The route says nothing of it.
    expect(view.getPathnameWithParams()).toBe(path);
    await later(6_100);
    expect(screen.queryByText(DONE)).toBeNull();
    expect(announced()).toBe(1);
  });

  it('is said on my offer, and not again on the next page', async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype as { scrollTo: () => void }, 'scrollTo');
    drive([LUCIA, JOSE]);
    await open(EVENT);
    await press(/^Minha oferta/);
    await press('Mais opções: Lúcia');
    await block('Lúcia');
    await screen.findByText('0 de 4 lugares ocupados');
    expect(await screen.findAllByText(DONE)).toHaveLength(1);
    expect(texts().join()).not.toContain('Lúcia');
    // The passengers are far down on that page.
    expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
    await press('Voltar');
    await heading('Caronas oferecidas');
    await settle();
    expect(screen.queryByText(DONE)).toBeNull();
    expect(announced()).toBe(1);
  });

  it('is said where the member went meanwhile, when the answer comes late', async () => {
    const answer = held();
    phone.api.on('post', '/api/v1/bookings/:id/block', async () => {
      await answer.wait;
      return noContent();
    });
    await open(EVENT);
    await book();
    await block();
    await act(async () => router.back());
    await screen.findByText('Seu motorista');
    expect(screen.queryByText(DONE)).toBeNull();
    await answer.release();
    // This page is drawn anew, without the ride.
    await screen.findByText(GONE);
    await settle();
    expect(screen.getAllByText(DONE)).toHaveLength(1);
    expect(announced()).toBe(1);
  });

  it.each([
    ['failed', () => problem(500)],
    ['was refused', () => problem(404, 'booking-not-found')],
    ['has no known outcome', () => HttpResponse.error()],
  ])('is not said when the block %s', async (_name, answer) => {
    answers('block', answer);
    await open(EVENT);
    await book();
    await block();
    await settle();
    expect(screen.queryByText(DONE)).toBeNull();
    await act(async () => router.back());
    await settle();
    await act(async () => router.back());
    await heading('Caronas oferecidas');
    await settle();
    expect(screen.queryByText(DONE)).toBeNull();
    expect(announced()).toBe(0);
  });
});

describe('a block of the driver of my next ride', () => {
  const RIDES = getListMyRidesQueryKey();
  const HEADER = 'Sua próxima carona';
  const tab = (name: string | RegExp) => screen.findByRole('tab', { name });
  const INVITED = booking({
    id: id(85),
    offer_id: id(86),
    direction: 'from_event',
    departure_at: WORSHIP.ends_at,
    status: 'pending',
    initiated_by: 'driver',
  });
  const expectNobody = () => {
    expect(texts().join()).not.toContain('Marcos');
    expect(screen.queryByText(HEADER)).toBeNull();
    expect(screen.queryByRole('link', { name: /^(Ligar|WhatsApp)/ })).toBeNull();
    expect(memory()).not.toContain(REVEAL.phone);
  };
  /** From the header to the page of the booking, and back to the header. */
  const block = async () => {
    await press('Ver detalhes');
    await screen.findByText(NUMBER);
    await press('Bloquear: Marcos');
    await press('Bloquear Marcos');
    await heading('Eventos');
    await settle();
  };
  const readAgain = async () => {
    await act(async () => queryClient.invalidateQueries());
    await settle();
  };

  it('empties the header, the list and the badge, while the API still has the ride', async () => {
    ride(RIDE, INVITED);
    answers('block');
    await open('/events');
    await screen.findByRole('link', { name: /^Ligar/ });
    expect(await tab('Minhas caronas, 1 para responder')).toBeOnTheScreen();
    await block();
    const { reveals } = phone.api;
    expectNobody();
    expect(await tab('Minhas caronas')).toBeOnTheScreen();
    await readAgain();
    expectNobody();
    await userEvent.press(await tab('Minhas caronas'));
    expect(await screen.findByText(/^Você ainda não tem caronas marcadas\./)).toBeOnTheScreen();
    await userEvent.press(await tab('Eventos'));
    await settle();
    expectNobody();
    expect(phone.api.reveals).toBe(reveals);
  });

  it.each([
    ['is loaded', false],
    ['cannot be loaded', true],
  ])('does the same when the event has just ended and the past %s', async (_name, fails) => {
    jest.setSystemTime(new Date('2027-01-10T11:25:00-03:00'));
    ride({ ...RIDE, direction: 'round_trip' });
    answers('block');
    await open('/events');
    await screen.findByRole('link', { name: /^Ligar/ });
    if (fails) {
      server.use(
        http.get(url('/api/v1/me/rides'), ({ request }) =>
          new URL(request.url).searchParams.get('past') === 'true'
            ? problem(500)
            : HttpResponse.json({ items: [], next_cursor: null }),
        ),
      );
    }
    jest.setSystemTime(new Date('2027-01-10T11:35:00-03:00'));
    await act(async () => queryClient.invalidateQueries({ queryKey: RIDES }));
    await settle();
    // The way back is still on.
    expect(screen.getByText(HEADER)).toBeOnTheScreen();
    await block();
    const { reveals } = phone.api;
    expectNobody();
    await readAgain();
    expectNobody();
    expect(phone.api.reveals).toBe(reveals);
  });

  it('is not written to the device again when only the summary was there', async () => {
    const HELENA = booking({
      id: id(87),
      offer_id: id(88),
      direction: 'from_event',
      departure_at: WORSHIP.ends_at,
      counterpart: { first_name: 'Helena', tile: 5 },
    });
    ride(RIDE, HELENA);
    const myWayBack = { ...MINE, direction: 'from_event' as const, departure_at: WORSHIP.ends_at };
    phone.api.rides = phone.api.rides.map((rides) => ({ ...rides, offers: [myWayBack] }));
    answers('block');
    const stored = async () => (await AsyncStorage.getItem('query-cache.v1')) ?? '';
    await open('/events');
    await screen.findByRole('link', { name: /^Ligar/ });
    await persistQueryClientSave({ queryClient, ...persistOptionsFor(MEMBER_ID) });
    const kept = await stored();
    expect(kept).toContain('Marcos');
    await screen.unmount();
    queryClient.clear();
    await AsyncStorage.setItem('query-cache.v1', kept);
    server.use(http.get(url('/api/v1/me/rides'), () => problem(500)));

    await open('/events');
    await screen.findByText(HEADER);
    await block();
    expect(texts().join()).not.toContain('Marcos');
    expect(memory()).not.toContain(REVEAL.phone);
    // The app writes it by itself a moment later.
    await later(5_000);
    expect(await stored()).toContain('Helena');
    expect(await stored()).not.toContain('Marcos');
    expect(await stored()).not.toContain(RIDE.id);
  });

  it('leaves the history alone, but not the page of my offer', async () => {
    jest.setSystemTime(new Date('2027-01-10T12:00:00-03:00'));
    drive([{ ...LUCIA, direction: 'to_event' }], { direction: 'to_event' });
    answers('block');
    const history = async () =>
      userEvent.press(await screen.findByRole('radio', { name: /^Anteriores/ }));
    await open('/my-rides');
    await history();
    await press(/^Minha oferta de carona, ida, 1 de 4/);
    await press('Mais opções: Lúcia');
    await press('Bloquear: Lúcia');
    await press('Bloquear Lúcia');
    await screen.findByText('0 de 4 lugares ocupados');
    await settle();
    expect(screen.queryByText('Lúcia')).toBeNull();
    await press('Voltar');
    // That ride has happened, and the API keeps it.
    expect(await button(/^Minha oferta de carona, ida, 1 de 4/)).toBeOnTheScreen();
  });
});

describe('S-62, whom I blocked', () => {
  const people: BlockRead[] = [
    { member_id: id(90), first_name: 'Marcos', blocked_at: '2027-01-04T10:00:00-03:00' },
    { member_id: id(91), first_name: null, blocked_at: '2026-11-02T10:00:00-03:00' },
  ];
  let blocks: BlockRead[] = [];
  beforeEach(() => {
    blocks = people;
    server.use(
      http.get(url('/api/v1/me/blocks'), () =>
        HttpResponse.json({ items: blocks, next_cursor: null }),
      ),
    );
  });

  it('opens from the profile, and unblocks after a question', async () => {
    phone.api.on('delete', '/api/v1/members/:id/block', ({ path }) => {
      blocks = blocks.filter(({ member_id }) => !path.includes(member_id));
      return noContent();
    });
    await open('/profile');
    await press('Pessoas bloqueadas');
    await screen.findByText('Marcos');
    expect(screen.getByText('Bloqueio em 4 de jan. de 2027')).toBeOnTheScreen();
    expect(screen.getByText('Conta excluída')).toBeOnTheScreen();
    await press('Desbloquear: Marcos');
    expect(screen.getByRole('alert')).toHaveTextContent(/^Vocês vão poder ver as caronas/);
    await press('Manter bloqueio');
    expect(phone.api.calls).toEqual([]);
    await press('Desbloquear: Marcos');
    await press('Desbloquear: Marcos');
    expect(await screen.findByText('Pessoa desbloqueada.')).toBeOnTheScreen();
    expect(screen.queryByText('Marcos')).toBeNull();
    await press('Desbloquear: Conta excluída');
    await press('Desbloquear: Conta excluída');
    expect(await screen.findByText('Você não bloqueou ninguém.')).toBeOnTheScreen();
    expect(phone.api.calls.map(({ path }) => path)).toEqual([
      `/api/v1/members/${id(90)}/block`,
      `/api/v1/members/${id(91)}/block`,
    ]);
    await press('Voltar');
    await heading('Perfil');
  });

  it('shows the rides again when the block was lifted before they ended', async () => {
    answers('block');
    phone.api.on('delete', '/api/v1/members/:id/block', noContent);
    await open(EVENT);
    await press(/^Reserva com Marcos/);
    await press('Bloquear: Marcos');
    await press('Bloquear Marcos');
    await heading('Caronas oferecidas');
    expect(screen.queryByRole('button', { name: /^Reserva com/ })).toBeNull();
    await screen.unmount();
    await open('/settings/blocked');
    await press('Desbloquear: Marcos');
    await press('Desbloquear: Marcos');
    await screen.findByText('Pessoa desbloqueada.');
    await screen.unmount();
    await open(EVENT);
    expect(await button(/^Reserva com Marcos/)).toBeOnTheScreen();
  });

  it('says why it failed, and needs a connection', async () => {
    phone.api.on('delete', '/api/v1/members/:id/block', () => problem(500));
    await open('/settings/blocked');
    await press('Desbloquear: Marcos');
    await press('Desbloquear: Marcos');
    expect(await screen.findByText(/^Algo deu errado do nosso lado\./)).toBeOnTheScreen();
    await screen.unmount();
    queryClient.clear();
    await online(false);
    await open('/settings/blocked');
    expect(
      await screen.findByText('Conecte-se para ver as pessoas que você bloqueou.'),
    ).toBeOnTheScreen();
  });
});

it('lets nothing out of a report, a block or a mark', async () => {
  const SECRET = 'Dirigiu falando ao celular';
  const logs = (['log', 'info', 'warn', 'debug', 'error'] as const).map((level) =>
    jest.spyOn(console, level),
  );
  let stop = async () => undefined as void;
  try {
    jest.setSystemTime(new Date('2027-01-10T08:20:00-03:00'));
    answers('no-show');
    answers('block');
    answers('reports', () => (phone.api.calls.length === 2 ? problem(500) : noContent()));
    const view = await open(PAGE);
    await screen.findByText(NUMBER);
    stop = await measured();
    const routes: unknown[] = [];
    const note = () => routes.push(view.getPathnameWithParams(), view.getRouterState());
    await press('Não compareceu: Marcos');
    await press('Marcar que Marcos não apareceu');
    await screen.findByText(/^Registro enviado/);
    await press('Denunciar: Marcos');
    await choose('Segurança');
    await userEvent.type(screen.getByLabelText(/^Conte o que/), SECRET);
    note();
    await press('Enviar denúncia');
    await screen.findByText(/^Algo deu errado/);
    note();
    await press('Enviar denúncia');
    await screen.findByText(/^Denúncia enviada/);
    note();
    await settle();
    // Not in the memory either, once it was sent.
    expect(memory()).not.toContain(SECRET);
    expect(memory()).not.toContain('safety');
    expect(phone.api.calls[2]?.body).toEqual({ reason: 'safety', details: SECRET });
    await press('Bloquear também');
    note();
    await persistQueryClientSave({ queryClient, ...persistOptionsFor(MEMBER_ID) });
    await press('Bloquear Marcos');
    await settle();
    await persistQueryClientSave({ queryClient, ...persistOptionsFor(MEMBER_ID) });
    await later(5000);

    const events = jest.mocked(logEvent).mock.calls.map(([, name, params]) => [name, params]);
    expect(events).toContainEqual(['report_sent', {}]);
    const left = JSON.stringify([
      jest.mocked(AsyncStorage.setItem).mock.calls,
      jest.mocked(SecureStore.setItemAsync).mock.calls,
      routes,
      events,
      jest.mocked(Sentry.addBreadcrumb).mock.calls,
      jest.mocked(Sentry.captureMessage).mock.calls,
      logs.flatMap((spy) => spy.mock.calls.map((call) => call.map((part) => String(part)))),
    ]);
    expect(left).not.toMatch(/Dirigiu|celular|Marcos|blocked-now|98765/);
    expect(left).not.toMatch(/"(safety|harassment)"/);
    expect(JSON.stringify(events)).not.toContain(RIDE.id);
  } finally {
    await stop();
    logs.forEach((spy) => spy.mockRestore());
  }
});

describe.each([390, 320])('has room for large text on a %i dp screen', (width) => {
  it('S-70 and S-71', async () => {
    await open(`${PAGE}/report`);
    await choose('Segurança');
    await expectRoomForLargeText(width);
    await screen.unmount();
    await open(`${PAGE}/block`);
    await button('Bloquear Marcos');
    await expectRoomForLargeText(width);
  });

  it('S-62, the menu and the no-show', async () => {
    server.use(
      http.get(url('/api/v1/me/blocks'), () =>
        HttpResponse.json({
          items: [
            { member_id: id(90), first_name: 'Marcos', blocked_at: '2027-01-04T10:00:00-03:00' },
          ],
          next_cursor: null,
        }),
      ),
    );
    await open('/settings/blocked');
    await press('Desbloquear: Marcos');
    await expectRoomForLargeText(width);
    await screen.unmount();
    jest.setSystemTime(new Date('2027-01-10T08:20:00-03:00'));
    drive([LUCIA]);
    await open(MANAGE);
    await press('Não compareceu: Lúcia');
    await press('Mais opções: Lúcia');
    await expectRoomForLargeText(width);
  });
});
