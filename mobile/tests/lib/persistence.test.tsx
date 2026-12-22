import AsyncStorage from '@react-native-async-storage/async-storage';
import { dehydrate, QueryClient } from '@tanstack/react-query';
import {
  persistQueryClientRestore,
  persistQueryClientSave,
} from '@tanstack/react-query-persist-client';
import { render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import {
  getGetEventQueryKey,
  getGetInboxQueryKey,
  getListEventsQueryKey,
  getListMyRidesQueryKey,
} from '@/api/generated/endpoints';
import { MemberCache } from '@/lib/query/member-cache';
import { queryClient } from '@/lib/query/client';
import { clearStoredCache, persistOptionsFor } from '@/lib/query/persistence';
import { useSessionStore } from '@/lib/session/store';
import { signOut } from '@/lib/session/sign-out';

import { booking, event as rideEvent, id, offer, request, ridesFor } from '../support/rides';
import { MEMBER_ID } from '../support/server';

const STORE = 'query-cache.v1';
const PHONE = '+55 11 98765-4321';
const EVENT_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const LIST = getListEventsQueryKey();
const DETAIL = getGetEventQueryKey(EVENT_ID);
const INBOX = getGetInboxQueryKey();
const RIDES = getListMyRidesQueryKey();

const notice = {
  id: EVENT_ID,
  kind: 'booking_accepted',
  ref_type: 'booking',
  ref_id: EVENT_ID,
  created_at: '2027-01-05T09:00:00-03:00',
  read_at: null,
};

const event = {
  id: EVENT_ID,
  title: 'Culto de domingo',
  description: 'Entrada pela lateral.',
  starts_at: '2027-01-10T09:00:00-03:00',
  ends_at: '2027-01-10T11:00:00-03:00',
  is_active: true,
  venue_name: 'Igreja Exemplo',
  venue_point: { lat: -23.561414, lng: -46.655881 },
};
const point = { lat: -23.5505, lng: -46.6333 };

/** As much as the API could ever send about a ride, and more. */
const LEAKY = {
  notes: `Ligue para ${PHONE}`,
  phone: PHONE,
  name: 'Paulo Pereira',
  pickup_point: point,
  pickup_area_point: point,
  origin_area_point: point,
  vehicle_description: 'Gol prata',
};
const RIDE_EVENT = rideEvent(1, '2027-01-10');
const PASSENGER = {
  ...booking({ id: id(70), offer_id: id(71), role: 'driver', status: 'pending' }),
  ...LEAKY,
  counterpart: { first_name: 'Helena', tile: 9 },
};
const DRIVER = {
  ...booking({ id: id(72), offer_id: id(73), request_id: id(74) }),
  ...LEAKY,
  counterpart: { first_name: 'Paulo Pereira', tile: 66, phone: PHONE },
};
const MY_RIDES = {
  ...ridesFor(RIDE_EVENT, {
    offers: [{ ...offer({ id: id(75), bookings: [PASSENGER] }), ...LEAKY }],
    bookings: [DRIVER, { ...DRIVER, id: id(76), status: 'declined' }],
    requests: [
      { ...request({ id: id(77) }), ...LEAKY },
      request({ id: id(78), status: 'cancelled' }),
    ],
  }),
  phone: PHONE,
};
/** All that the list says without a connection. */
const MY_RIDES_KEPT = {
  event: {
    id: id(1),
    title: 'Culto de Domingo',
    starts_at: RIDE_EVENT.starts_at,
    ends_at: RIDE_EVENT.ends_at,
    is_active: true,
  },
  offers: [
    {
      id: id(75),
      departure_at: '2027-01-10T08:15:00-03:00',
      direction: 'round_trip',
      seats_taken: 0,
      seats_total: 3,
      status: 'open',
      bookings: [{ direction: 'to_event', initiated_by: 'passenger', status: 'pending' }],
    },
  ],
  bookings: [
    {
      id: id(72),
      counterpart: { first_name: 'Paulo', tile: 66 },
      departure_at: '2027-01-10T08:15:00-03:00',
      direction: 'to_event',
      initiated_by: 'passenger',
      role: 'passenger',
      status: 'accepted',
    },
  ],
  requests: [{ id: id(77), direction: 'round_trip', status: 'open' }],
};

/** Every kind of query the app will have (CS-003 plan section 6.3). */
function seed(client: QueryClient) {
  const all: [readonly unknown[], unknown][] = [
    [LIST, { items: [event], next_cursor: null }],
    [getListEventsQueryKey({ limit: 10 }), { items: [event], next_cursor: null }],
    [DETAIL, { ...event, organizer_phone: PHONE }],
    [['/api/v1/config'], { support_contact: PHONE }],
    [['/api/v1/me'], { name: 'Maria', phone: PHONE, email: 'maria@example.org' }],
    [RIDES, { items: [MY_RIDES], next_cursor: null }],
    [getListMyRidesQueryKey({ past: true }), { items: [MY_RIDES], next_cursor: null }],
    [['/api/v1/me/export'], { profile: { name: 'Maria', phone: PHONE } }],
    [
      INBOX,
      {
        pages: [
          { items: [{ ...notice, body: PHONE, name: 'Paulo' }], next_cursor: 'c', unread_count: 1 },
          { items: [{ ...notice, body: 'second page' }], next_cursor: null, unread_count: 1 },
        ],
        pageParams: [null, 'c'],
      },
    ],
    [['/api/v1/me/devices'], { expo_push_token: 'token' }],
    [['/api/v1/me/location'], { area_point: point }],
    [['/api/v1/me/notification-preferences'], { push: true }],
    [[`/api/v1/events/${EVENT_ID}/offers/nearby`, point], { items: [{ distance_km: 2, point }] }],
    [[`/api/v1/events/${EVENT_ID}/requests/nearby`], { items: [{ point }] }],
    [['/api/v1/bookings/1'], { id: 1, name: 'Paulo' }],
    [['/api/v1/bookings/1/reveal'], { phone: PHONE, pickup_point: point, vehicle: 'Gol' }],
    [['reveal', '1'], { phone: PHONE }],
    [['/api/v1/me/blocks'], { items: [{ first_name: 'Paulo', member_id: EVENT_ID }] }],
    [['blocked-now'], [{ booking: EVENT_ID, first_name: 'Paulo', tile: 1, at: 1 }]],
    [[{ path: '/api/v1/events' }], { phone: PHONE }],
  ];
  for (const [key, data] of all) client.setQueryData(key, data);
}

async function save(client: QueryClient, memberId = MEMBER_ID) {
  await persistQueryClientSave({ queryClient: client, ...persistOptionsFor(memberId) });
  return (await AsyncStorage.getItem(STORE)) ?? '';
}

async function restore(memberId = MEMBER_ID) {
  const client = newClient();
  await persistQueryClientRestore({ queryClient: client, ...persistOptionsFor(memberId) });
  return client;
}

const clients: QueryClient[] = [];
function newClient(): QueryClient {
  const client = new QueryClient();
  clients.push(client);
  return client;
}
// Otherwise their timers for a day would keep the test process alive.
afterEach(() => [...clients.splice(0), queryClient].forEach((client) => client.clear()));

it('stores events, notices and a summary of my rides, with nothing that finds or reaches a person', async () => {
  const client = newClient();
  seed(client);
  const stored = await save(client);
  const { clientState } = JSON.parse(stored) as { clientState: ReturnType<typeof dehydrate> };
  expect(clientState.queries.map(({ queryKey }) => queryKey)).toEqual([
    LIST,
    getListEventsQueryKey({ limit: 10 }),
    DETAIL,
    RIDES,
    INBOX,
  ]);
  // A notice names a kind and a target, and my rides are listed: only these may say "booking".
  expect(stored.replace(/"(kind|ref_type)":"\w+"|"bookings":/g, '')).not.toMatch(
    /reveal|nearby|location|booking|phone|point|Maria|Helena|Pereira|Gol|notes|example\.org|token|second page/i,
  );
  // Of the others only the first name of who drives me, and no id that opens nothing.
  expect(stored.match(/Paulo/g)).toHaveLength(1);
  for (const n of [70, 71, 73, 74, 76, 78]) expect(stored).not.toContain(id(n));
  // No phone, no position: neither as text nor as a pair of numbers.
  expect(stored).not.toMatch(/\+\d{2}|\d{4,5}-\d{4}(?!-)\b(?!-)/);
  expect(stored).not.toMatch(/-?\d{1,3}\.\d{3,}(?!Z)/);
  expect(stored).toContain('Culto de domingo');
});

it('stores the named fields and no other, whatever the API adds', async () => {
  const client = newClient();
  const grown = { ...event, driver_name: 'Paulo', seats: 3 };
  client.setQueryData<unknown>(LIST, { items: [grown], next_cursor: null, total: 1 });
  client.setQueryData<unknown>(DETAIL, grown);
  await save(client);
  const restored = await restore();
  const fields = 'description ends_at id is_active starts_at title venue_name'.split(' ');
  const list = restored.getQueryData<{ items: object[] }>(LIST);
  expect(Object.keys(list ?? {}).sort()).toEqual(['items', 'next_cursor']);
  expect(Object.keys(list?.items[0] ?? {}).sort()).toEqual(fields);
  expect(Object.keys(restored.getQueryData<object>(DETAIL) ?? {}).sort()).toEqual(fields);
});

it('keeps of my rides what the list says offline, field by field', async () => {
  const client = newClient();
  const hidden = { ...DRIVER, id: id(79), counterpart: { first_name: PHONE, tile: 66 } };
  client.setQueryData<unknown>(RIDES, {
    items: [
      MY_RIDES,
      { ...MY_RIDES, offers: 'broken' },
      ridesFor(RIDE_EVENT, { bookings: [hidden] }),
    ],
    next_cursor: null,
    total: 3,
  });
  await save(client);
  const restored = await restore();
  const nameless = { ...MY_RIDES_KEPT.bookings[0], id: id(79) };
  const kept = {
    items: [
      MY_RIDES_KEPT,
      {
        event: MY_RIDES_KEPT.event,
        offers: [],
        requests: [],
        bookings: [{ ...nameless, counterpart: { first_name: null, tile: 66 } }],
      },
    ],
    next_cursor: null,
    summary: true,
  };
  expect(restored.getQueryData(RIDES)).toEqual(kept);
  // Stored once more after the restart: nothing is lost.
  await save(restored);
  expect((await restore()).getQueryData(RIDES)).toEqual(kept);
});

it('keeps the first page of the notices, field by field', async () => {
  const client = newClient();
  const pages = [
    {
      items: [
        { ...notice, body: PHONE },
        { ...notice, kind: 'from_the_future' },
      ],
      next_cursor: 'c',
      unread_count: 7,
      total: 9,
    },
    { items: [notice], next_cursor: null, unread_count: 7 },
  ];
  client.setQueryData<unknown>(INBOX, { pages, pageParams: [null, 'c'] });
  await save(client);
  expect((await restore()).getQueryData(INBOX)).toEqual({
    pages: [{ items: [notice], next_cursor: 'c', unread_count: 7 }],
    pageParams: [null],
  });
});

it('leaves out free text with a contact, and an event it cannot read', async () => {
  const client = newClient();
  client.setQueryData<unknown>(LIST, {
    items: [
      { ...event, description: `Dúvidas: ${PHONE}` },
      { ...event, title: `Fale com ${PHONE}` },
      { id: 'broken' },
    ],
    next_cursor: null,
  });
  await save(client);
  const { venue_point: _point, ...kept } = event;
  expect((await restore()).getQueryData(LIST)).toEqual({
    items: [{ ...kept, description: null }],
    next_cursor: null,
  });
});

it('never stores a mutation or an error', async () => {
  const client = newClient();
  const mutation = client.getMutationCache().build(client, { mutationFn: async () => 1 });
  mutation.state.isPaused = true;
  mutation.state.variables = { phone: PHONE };
  seed(client);
  const failed = client.getQueryCache().find({ queryKey: LIST });
  failed?.setState({ error: new Error(PHONE), fetchFailureReason: new Error(PHONE) });
  const stored = await save(client);
  expect(JSON.parse(stored)).toMatchObject({ clientState: { mutations: [] } });
  expect(stored).not.toContain('98765');
});

it('checks again what it reads: a fuller copy of another version is cut down', async () => {
  const client = newClient();
  seed(client);
  const full = {
    timestamp: Date.now(),
    buster: persistOptionsFor(MEMBER_ID).buster,
    clientState: dehydrate(client),
  };
  await AsyncStorage.setItem(STORE, JSON.stringify(full));
  const restored = await restore();
  expect(restored.getQueryCache().getAll()).toHaveLength(5);
  expect(restored.getQueryData(RIDES)).toEqual({
    items: [MY_RIDES_KEPT],
    next_cursor: null,
    summary: true,
  });
  expect(restored.getQueryData(DETAIL)).not.toHaveProperty('venue_point');
});

it('removes a copy whose writing ended after the sign-out', async () => {
  const client = newClient();
  seed(client);
  const write = jest.mocked(AsyncStorage.setItem);
  const real = write.getMockImplementation();
  write.mockImplementationOnce(async (name, value) => {
    // The session ends while the file is being written.
    await clearStoredCache();
    await real?.(name, value);
  });
  await save(client);
  await waitFor(async () => expect(await AsyncStorage.getItem(STORE)).toBeNull());
  expect(write).toHaveBeenCalledWith(STORE, expect.anything());
});

it('is not read by another member', async () => {
  const client = newClient();
  seed(client);
  await save(client);
  const other = await restore('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
  expect(other.getQueryCache().getAll()).toHaveLength(0);
  await expect(AsyncStorage.getItem(STORE)).resolves.toBeNull();
});

it('forgets after a day, even when something newer kept the store alive', async () => {
  const client = newClient();
  const day = 24 * 60 * 60_000;
  client.setQueryData(
    LIST,
    { items: [event], next_cursor: null },
    { updatedAt: Date.now() - day - 1 },
  );
  client.setQueryData(DETAIL, event);
  await save(client);
  expect((await restore()).getQueryCache().getAll()).toHaveLength(1);
});

it('neither writes nor restores once the session ended', async () => {
  const client = newClient();
  seed(client);
  await save(client);
  const late = persistOptionsFor(MEMBER_ID);
  const reading = persistQueryClientRestore({ queryClient, ...late });
  await clearStoredCache();
  await reading;
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  await persistQueryClientSave({ queryClient: client, ...late });
  await expect(AsyncStorage.getItem(STORE)).resolves.toBeNull();
});

it('restores for the member who is signed in, and deletes at sign-out', async () => {
  const client = newClient();
  seed(client);
  await save(client);
  useSessionStore.setState({ status: 'approved', memberId: MEMBER_ID });
  await render(
    <MemberCache>
      <Text>tela</Text>
    </MemberCache>,
  );
  expect(screen.getByText('tela')).toBeOnTheScreen();
  await waitFor(() => expect(queryClient.getQueryData(LIST)).toBeDefined());
  await signOut('user');
  await expect(AsyncStorage.getAllKeys()).resolves.toEqual([]);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
});
