/** Where repeating an offer (CS-012) meets blocks, reports and no-shows (CS-022). */
import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, screen, userEvent, waitFor } from '@testing-library/react-native';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';

import type { BookingRead, EventRides, OfferRead } from '@/api/generated/model';
import { useOfferToRepeat } from '@/features/rides/queries';
import { hideBlocked } from '@/lib/query/blocked';
import { queryClient } from '@/lib/query/client';

import {
  asPassenger,
  button,
  expectRoomForLargeText,
  heading,
  later,
  open,
  press,
  REVEAL_TO_DRIVER,
  settle,
  texts,
  WORSHIP,
} from '../support/passenger';
import { booking, event, id, offer, ridesFor } from '../support/rides';
import { server, url } from '../support/server';

const phone = asPassenger();
const PRAYER = event(2, '2027-01-13', { title: 'Reunião de oração' });
const OTHER = 'Repetir em outro evento';
const DONE = 'Bloqueio feito.';

const LUCIA = booking({
  id: id(81),
  role: 'driver',
  direction: 'round_trip',
  counterpart: { first_name: 'Lúcia', tile: 9 },
});
const MINE = offer({ seats_total: 4, seats_taken: 1, bookings: [LUCIA] });
const MANAGE = `/offer/${MINE.id}/manage`;
const NEW = offer({ id: id(70), event_id: PRAYER.id, seats_total: 4 });

const drive = (changes: Partial<OfferRead> = {}, ...others: EventRides[]) => {
  phone.api.reveal = REVEAL_TO_DRIVER;
  phone.api.bookings = [LUCIA];
  phone.api.rides = [ridesFor(WORSHIP, { offers: [{ ...MINE, ...changes }] }), ...others];
};
/** The API ends the bookings a little later: until then it still answers them. */
const blocks = () =>
  phone.api.on('post', '/api/v1/bookings/:id/block', () => new HttpResponse(null, { status: 204 }));
const blockLucia = async () => {
  await press('Mais opções: Lúcia');
  await press('Bloquear: Lúcia');
  await press('Bloquear Lúcia');
  await screen.findByText('0 de 4 lugares ocupados');
};
const memory = () =>
  JSON.stringify(
    [queryClient.getQueryCache(), queryClient.getMutationCache()].map((cache) =>
      cache.getAll().map(({ state }) => state),
    ),
  );
const lists = () => JSON.stringify(queryClient.getQueriesData({ queryKey: ['/api/v1/me/rides'] }));

beforeEach(() => {
  drive();
  server.use(
    http.get(url('/api/v1/events'), () =>
      HttpResponse.json({ items: [WORSHIP, PRAYER], next_cursor: null }),
    ),
  );
  focusManager.setFocused(true);
});
afterEach(() => focusManager.setFocused(undefined));

it('keeps a blocked person away while the offer is repeated', async () => {
  // She also asked for a seat in an offer for the other event.
  const there = { ...LUCIA, id: id(83), event_id: PRAYER.id, direction: 'from_event' as const };
  const mineThere = offer({
    id: id(71),
    event_id: PRAYER.id,
    direction: 'from_event',
    seats_taken: 1,
    bookings: [there],
  });
  drive({ direction: 'to_event' }, ridesFor(PRAYER, { offers: [mineThere] }));
  blocks();
  const made = { ...NEW, direction: 'to_event' as const };
  phone.api.on('post', '/api/v1/offers/:id/repeat', () => {
    // From here on only what the app wrote itself is in the lists.
    server.use(http.get(url('/api/v1/me/rides'), () => HttpResponse.error()));
    return HttpResponse.json(made, { status: 201 });
  });
  await open(MANAGE);
  await blockLucia();
  await press(OTHER);
  await userEvent.press(await screen.findByRole('radio', { name: /^Reunião de oração/ }));
  expect(texts().join()).not.toContain('Lúcia');
  // Read again while the page is open, and the API still has her.
  await act(async () => queryClient.invalidateQueries());
  await settle();
  expect(lists()).toContain(mineThere.id);
  expect(lists()).not.toContain('Lúcia');
  await press('Oferecer para este evento');
  expect(await screen.findByText(/^Sua oferta está no ar\. /)).toBeOnTheScreen();
  expect(screen.getByText('0 de 4 lugares ocupados')).toBeOnTheScreen();
  expect(lists()).toContain(made.id);
  expect(lists()).not.toContain('Lúcia');
  expect(memory()).not.toContain(REVEAL_TO_DRIVER.phone);
});

it.each<[string, Partial<OfferRead>, string]>([
  ['to come', {}, '2027-01-05T12:00:00-03:00'],
  ['past', { status: 'completed' }, '2027-01-10T14:00:00-03:00'],
])('takes no passenger along from an offer that is %s', async (_name, changes, now) => {
  jest.setSystemTime(new Date(now));
  const status: BookingRead['status'] = changes.status ? 'completed' : 'accepted';
  drive({ ...changes, bookings: [{ ...LUCIA, status }] });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = await renderHook(() => useOfferToRepeat(MINE.id), { wrapper });
  await waitFor(() => expect(result.current.old?.offer.id).toBe(MINE.id));
  expect(JSON.stringify(result.current.old)).not.toMatch(/Lúcia|bookings/);
  const before = result.current.old;
  await act(async () => hideBlocked(queryClient, LUCIA));
  expect(result.current.old?.offer.id).toBe(MINE.id);
  expect(JSON.stringify([before, result.current.old])).not.toContain('Lúcia');
});

describe('on my offer', () => {
  const names = () =>
    screen.getAllByRole('button').map(({ props }) => props.accessibilityLabel as string);

  it.each<[string, Partial<OfferRead>, string, string[]]>([
    [
      'to come',
      {},
      '2027-01-05T12:00:00-03:00',
      ['Mais opções: Lúcia', 'Editar oferta', OTHER, 'Cancelar oferta'],
    ],
    [
      'with hidden notes',
      { notes: 'Oi', notes_hidden: true },
      '2027-01-05T12:00:00-03:00',
      ['Mais opções: Lúcia', 'Editar oferta', OTHER, 'Cancelar oferta'],
    ],
    ['cancelled', { status: 'cancelled', bookings: [] }, '2027-01-05T12:00:00-03:00', [OTHER]],
    [
      'just over',
      {},
      '2027-01-10T14:00:00-03:00',
      ['Não compareceu: Lúcia', 'Mais opções: Lúcia', OTHER, 'Cancelar oferta'],
    ],
    [
      'completed',
      { status: 'completed', bookings: [{ ...LUCIA, status: 'completed' }] },
      '2027-01-10T14:00:00-03:00',
      ['Mais opções: Lúcia', OTHER],
    ],
  ])('comes after what is about a person: %s', async (_name, changes, now, expected) => {
    jest.setSystemTime(new Date(now));
    drive(changes);
    await open(MANAGE);
    await button(OTHER);
    const shown = names();
    expect(shown.filter((name) => expected.includes(name))).toEqual(expected);
    expect(shown.filter((name) => name === OTHER)).toHaveLength(1);
    // The menu of a person opens above it, not around it.
    if (expected.includes('Mais opções: Lúcia')) {
      await press('Mais opções: Lúcia');
      const all = names();
      expect(all.indexOf('Bloquear: Lúcia')).toBeGreaterThan(-1);
      expect(all.indexOf('Bloquear: Lúcia')).toBeLessThan(all.indexOf(OTHER));
    }
    await expectRoomForLargeText(320);
  });
});

it.each([
  ['a quick', 0],
  ['a long', 6_100],
])('says "Bloqueio feito." once, and not again after %s visit to the page', async (_name, stay) => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
  announce.mockClear();
  const announced = () => announce.mock.calls.filter(([text]) => text === DONE).length;
  blocks();
  await open(MANAGE);
  await blockLucia();
  expect(await screen.findAllByText(DONE)).toHaveLength(1);
  await press(OTHER);
  await heading('Repetir oferta');
  await settle();
  expect(screen.queryByText(DONE)).toBeNull();
  await later(stay);
  await press('Voltar');
  await screen.findByText('0 de 4 lugares ocupados');
  await settle();
  expect(screen.queryByText(DONE)).toBeNull();
  expect(announced()).toBe(1);
  announce.mockRestore();
});
