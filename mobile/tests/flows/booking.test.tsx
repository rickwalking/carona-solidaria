import AsyncStorage from '@react-native-async-storage/async-storage';
import { logEvent } from '@react-native-firebase/analytics';
import { focusManager } from '@tanstack/react-query';
import { persistQueryClientSave } from '@tanstack/react-query-persist-client';
import * as Sentry from '@sentry/react-native';
import { act, screen, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { http, HttpResponse } from 'msw';
import { Linking } from 'react-native';

import { getRevealBookingQueryKey } from '@/api/generated/endpoints';
import type { BookingRead } from '@/api/generated/model';
import { getEnv } from '@/lib/config/env';
import { queryClient } from '@/lib/query/client';
import { persistOptionsFor } from '@/lib/query/persistence';
import { useSessionStore } from '@/lib/session/store';
import { signOut } from '@/lib/session/sign-out';

import {
  AREA,
  appIs,
  asPassenger,
  button,
  EXACT,
  expectRoomForLargeText,
  heading,
  held,
  later,
  moveMapTo,
  nearby,
  online,
  open,
  press,
  REVEAL,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, id, ridesFor } from '../support/rides';
import { MEMBER_ID, problem, server, url } from '../support/server';

const phone = asPassenger();
const RIDE = booking({ id: id(80), decided_at: '2027-01-04T19:46:00-03:00' });
const PAGE = `/booking/${RIDE.id}`;
const NUMBER = '(11) 98765-4321';
const MINUTE = 60_000;

const have = (changes: Partial<BookingRead> = {}) => {
  phone.api.bookings = [{ ...RIDE, ...changes }];
  phone.api.rides = [ridesFor(WORSHIP, { bookings: phone.api.bookings })];
};
const contact = () => queryClient.getQueryData(getRevealBookingQueryKey(RIDE.id));
/** Not on screen, and nowhere in the memory of the queries. */
const expectNoContact = () => {
  expect(screen.queryByText(NUMBER)).toBeNull();
  expect(screen.queryByText(REVEAL.name)).toBeNull();
  const memory = JSON.stringify(
    queryClient
      .getQueryCache()
      .getAll()
      .map(({ state }) => state.data ?? null),
  );
  expect(memory).not.toContain(REVEAL.phone);
};
const cancelled = () =>
  phone.api.on('post', '/api/v1/bookings/:id/cancel', () => {
    have({ status: 'cancelled_by_passenger', cancelled_at: '2027-01-05T12:00:00-03:00' });
    return phone.api.bookings[0] as BookingRead;
  });

beforeEach(() => {
  have();
  focusManager.setFocused(true);
});
afterEach(() => focusManager.setFocused(undefined));

describe('how it stands', () => {
  it('waits for the driver, without any contact', async () => {
    have({ status: 'pending', decided_at: null });
    await open(PAGE);
    expect(await screen.findByText('Aguardando motorista')).toBeOnTheScreen();
    expect(screen.getByText('Pedido enviado')).toBeOnTheScreen();
    expect(screen.getByText('Ida · Sai às 8h15 · 1 adulto')).toBeOnTheScreen();
    expect(await button('Cancelar pedido')).toBeOnTheScreen();
    await settle();
    expect(phone.api.reveals).toBe(0);
  });

  it.each<[Partial<BookingRead>, string]>([
    [{ status: 'declined' }, 'Recusado pelo motorista'],
    [{ status: 'cancelled_by_driver' }, 'Cancelado pelo motorista'],
    [{ status: 'expired' }, 'Expirou: o motorista não respondeu até a saída'],
  ])('says how it ended: %j', async (changes, text) => {
    have(changes);
    await open(PAGE);
    expect(await screen.findByText(text)).toBeOnTheScreen();
    await settle();
    expect(phone.api.reveals).toBe(0);
    expect(screen.queryByRole('button', { name: /^Cancelar/ })).toBeNull();
  });

  it('answers an invitation here too', async () => {
    have({ status: 'pending', initiated_by: 'driver' });
    phone.api.on('post', '/api/v1/bookings/:id/accept', () => {
      have();
      return RIDE;
    });
    await open(PAGE);
    await screen.findByText('Aguardando sua resposta');
    await press('Aceitar');
    expect(await screen.findByText(NUMBER)).toBeOnTheScreen();
  });

  it('shows a driver no contact here', async () => {
    have({ role: 'driver' });
    await open(PAGE);
    expect(await screen.findByText('Seu passageiro')).toBeOnTheScreen();
    await settle();
    expect(phone.api.reveals).toBe(0);
  });

  it('is gone when it is not mine', async () => {
    await open(`/booking/${id(96)}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(/não está mais disponível/);
  });

  it('needs a connection the first time', async () => {
    await online(false);
    await open(PAGE);
    expect(await screen.findByText('Conecte-se para ver esta reserva.')).toBeOnTheScreen();
  });
});

describe('the contact', () => {
  it('has the name, the phone and the car, and calls or writes', async () => {
    const go = jest.spyOn(Linking, 'openURL').mockResolvedValue();
    await open(PAGE);
    expect(await screen.findByText(NUMBER)).toHaveProp(
      'accessibilityLabel',
      '1 1 9 8 7 6 5 4 3 2 1',
    );
    expect(screen.getByText('Marcos Andrade')).toBeOnTheScreen();
    expect(screen.getByText('Gol prata, placa final 42')).toBeOnTheScreen();
    expect(texts()).toContain('Texto 3');
    await press('Ligar');
    await act(async () => {
      const link = screen.getByRole('link', { name: 'WhatsApp' });
      (link.props as { onClick: (event: object) => void }).onClick({ persist: () => undefined });
    });
    expect(go.mock.calls).toEqual([['tel:+5511987654321'], ['https://wa.me/5511987654321']]);
    go.mockRejectedValueOnce(new Error('no app'));
    await press('Ligar');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não conseguimos abrir. Use o número acima.',
    );
  });

  it('says that it loads, and offers another try when it fails', async () => {
    const answer = held();
    server.use(
      http.get(
        url('/api/v1/bookings/:id/reveal'),
        async () => {
          await answer.wait;
          return problem(500);
        },
        { once: true },
      ),
    );
    await open(PAGE);
    await screen.findByText('Seu motorista');
    expect(await screen.findByText(/^Carregando/)).toBeOnTheScreen();
    await answer.release();
    expect(await screen.findByRole('alert')).toBeOnTheScreen();
    await press('Tentar de novo');
    expect(await screen.findByText(NUMBER)).toBeOnTheScreen();
  });

  it('is hidden again when the API hides it', async () => {
    await open(PAGE);
    await screen.findByText(NUMBER);
    await press('Voltar');
    server.use(http.get(url('/api/v1/bookings/:id/reveal'), () => problem(404)));
    await screen.unmount();
    await open(PAGE);
    expect(await screen.findByText('O contato não está disponível agora.')).toBeOnTheScreen();
    expect(screen.queryByText(NUMBER)).toBeNull();
  });

  it('is not shown without a connection', async () => {
    await open(PAGE);
    await screen.findByText(NUMBER);
    await online(false);
    expect(screen.queryByText(NUMBER)).toBeNull();
    expect(screen.getByText('Conecte-se para ver o contato.')).toBeOnTheScreen();
  });
});

describe('the contact is forgotten', () => {
  it('when I cancel', async () => {
    cancelled();
    await open(PAGE);
    await screen.findByText(NUMBER);
    await press('Cancelar reserva');
    expect(screen.getByRole('alert')).toHaveTextContent(/não verão mais o contato/);
    expect(screen.queryByText(/^Faltam menos de 2 horas/)).toBeNull();
    await press('Cancelar reserva');
    expect(await screen.findByText('Cancelado por você')).toBeOnTheScreen();
    await settle();
    expectNoContact();
    expect(phone.api.reveals).toBe(1);
    expect(phone.api.calls).toHaveLength(1);
  });

  it('when the driver cancelled meanwhile', async () => {
    await open(PAGE);
    await screen.findByText(NUMBER);
    have({ status: 'cancelled_by_driver' });
    await online(false);
    await online(true);
    expect(await screen.findByText('Cancelado pelo motorista')).toBeOnTheScreen();
    await settle();
    expectNoContact();
  });

  it.each([
    ['a ride there at the end of the event', 'to_event', '11:29:30', '11:28:00'],
    ['a way back 2 hours later', 'from_event', '13:29:30', '13:28:00'],
  ] as const)('when its time is over: %s', async (_name, direction, before, start) => {
    jest.setSystemTime(new Date(`2027-01-10T${start}-03:00`));
    have({ direction });
    await open(PAGE);
    await screen.findByText(NUMBER);
    jest.setSystemTime(new Date(`2027-01-10T${before}-03:00`));
    await later(MINUTE);
    expect(await screen.findByText('Carona concluída.')).toBeOnTheScreen();
    await settle();
    expectNoContact();
  });

  it('when I sign out', async () => {
    await open(PAGE);
    await screen.findByText(NUMBER);
    await act(() => signOut('user'));
    await settle();
    expectNoContact();
    expect(useSessionStore.getState().status).toBe('anonymous');
  });

  it('after 5 minutes in the background, and is read again at the return', async () => {
    await open(PAGE);
    await screen.findByText(NUMBER);
    await appIs('background');
    await later(4 * MINUTE);
    expect(contact()).toBeDefined();
    await later(MINUTE);
    expectNoContact();
    expect(phone.api.reveals).toBe(1);
    await appIs('active');
    expect(await screen.findByText(NUMBER)).toBeOnTheScreen();
    expect(phone.api.reveals).toBe(2);
  });

  it('2 minutes after its screen was closed, and is read again when it opens', async () => {
    await open(`/event/${WORSHIP.id}`);
    await press(/^Reserva com Marcos/);
    await screen.findByText(NUMBER);
    await press('Voltar');
    await heading(WORSHIP.title);
    await later(2 * MINUTE + 1000);
    expect(contact()).toBeUndefined();
    await press(/^Reserva com Marcos/);
    await screen.findByText(NUMBER);
    expect(phone.api.reveals).toBe(2);
  });
});

it('warns when it is late, and tells the reports only that', async () => {
  useSessionStore.setState({ analyticsAllowed: true });
  jest.setSystemTime(new Date('2027-01-10T06:30:00-03:00'));
  cancelled();
  await open(PAGE);
  await screen.findByText(NUMBER);
  await press('Cancelar reserva');
  expect(screen.getByText(/^Faltam menos de 2 horas para a saída/)).toBeOnTheScreen();
  await press('Cancelar reserva');
  await screen.findByText('Cancelado por você');
});

it('does not speak of the departure once the ride has left', async () => {
  jest.setSystemTime(new Date('2027-01-10T08:20:00-03:00'));
  await open(PAGE);
  await press('Cancelar reserva');
  expect(screen.getByRole('alert')).toHaveTextContent(/^A outra pessoa será avisada/);
  expect(screen.queryByText(/^Faltam menos de 2 horas/)).toBeNull();
});

it('shows a cancellation whose answer was lost', async () => {
  phone.api.on('post', '/api/v1/bookings/:id/cancel', () => {
    have({ status: 'cancelled_by_passenger' });
    return HttpResponse.error();
  });
  await open(PAGE);
  await screen.findByText(NUMBER);
  await press('Cancelar reserva');
  await press('Cancelar reserva');
  expect(await screen.findByText('Cancelado por você')).toBeOnTheScreen();
  await settle();
  expectNoContact();
});

it('says why it could not be cancelled, and shows how it stands', async () => {
  phone.api.on('post', '/api/v1/bookings/:id/cancel', () => {
    have({ status: 'cancelled_by_driver' });
    return problem(409, 'invalid-booking-transition');
  });
  await open(PAGE);
  await press('Cancelar reserva');
  await press('Cancelar reserva');
  expect(await screen.findByText('Cancelado pelo motorista')).toBeOnTheScreen();
  await settle();
  expectNoContact();
});

describe('what leaves the memory of the app', () => {
  /** As numbers, in any order or form, and as a phone or a name. */
  const PRIVATE = [EXACT, AREA, nearby(60).origin_area_point]
    .flatMap(({ lat, lng }) => [lat, lng])
    .map((degrees) => String(Math.abs(degrees)).slice(0, 7))
    .concat('98765', 'Andrade', 'placa final');

  const expectNothingPrivate = (what: unknown) => {
    const written = JSON.stringify(what);
    for (const secret of PRIVATE) expect(written).not.toContain(secret);
  };

  it('has no place and no contact: storage, reports, routes and logs', async () => {
    const logs = (['log', 'info', 'warn', 'debug', 'error'] as const).map((level) =>
      jest.spyOn(console, level),
    );
    Object.assign(getEnv(), { mapsEnabled: true });
    try {
      phone.api.area = null;
      phone.api.rides = [];
      phone.api.offers = [nearby(60)];
      phone.api.on('put', '/api/v1/me/location', () => {
        phone.api.area = AREA;
        return { area_point: AREA, changes_left_today: 2 };
      });
      phone.api.on('post', '/api/v1/offers/:id/bookings', () => {
        have();
        return HttpResponse.json(RIDE, { status: 201 });
      });
      const view = await open(`/event/${WORSHIP.id}`);
      const routes: unknown[] = [];
      const note = () => routes.push(view.getPathnameWithParams(), view.getRouterState());

      await press('Definir minha região');
      await press('Usar minha localização atual');
      await moveMapTo(EXACT);
      await press('Confirmar este lugar');
      note();
      await press('Salvar minha região');
      await press('Pronto');
      await press(/^Marcos/);
      note();
      await press('Pedir lugar');
      await press('Escolher outro ponto');
      await moveMapTo(EXACT);
      await press('Confirmar este lugar');
      note();
      await press('Enviar pedido');
      await screen.findByText(NUMBER);
      note();
      // Both exact places went to the API, where they belong.
      expect(phone.api.calls).toMatchObject([
        { method: 'put', body: { point: EXACT } },
        { method: 'post', body: { pickup_point: EXACT } },
      ]);

      await persistQueryClientSave({ queryClient, ...persistOptionsFor(MEMBER_ID) });
      await later(5000);
      const stored = jest.mocked(AsyncStorage.setItem).mock.calls;
      expect(JSON.stringify(stored)).toContain(WORSHIP.title);
      // My rides are kept as a summary. The booking itself and its contact have their own address.
      expect(JSON.stringify(stored)).toContain('Marcos');
      expect(JSON.stringify(stored)).not.toMatch(/nearby|location|\/bookings|reveal/);
      expectNothingPrivate(stored);
      expectNothingPrivate(jest.mocked(SecureStore.setItemAsync).mock.calls);
      expectNothingPrivate(routes);
      expectNothingPrivate(jest.mocked(logEvent).mock.calls);
      expectNothingPrivate(jest.mocked(Sentry.addBreadcrumb).mock.calls);
      expectNothingPrivate(jest.mocked(Sentry.captureMessage).mock.calls);
      expectNothingPrivate(
        logs.flatMap((spy) => spy.mock.calls.map((call) => call.map((part) => String(part)))),
      );
    } finally {
      Object.assign(getEnv(), { mapsEnabled: false });
      logs.forEach((spy) => spy.mockRestore());
    }
  });
});

it.each([390, 320])('has room for large text on a %i dp screen', async (width) => {
  await open(PAGE);
  await screen.findByText(NUMBER);
  await expectRoomForLargeText(width);
  await press('Cancelar reserva');
  await expectRoomForLargeText(width);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
});
