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
  getListEventsQueryKey,
  getListMyRidesQueryKey,
} from '@/api/generated/endpoints';
import { MemberCache } from '@/lib/query/member-cache';
import { queryClient } from '@/lib/query/client';
import { clearStoredCache, persistOptionsFor } from '@/lib/query/persistence';
import { useSessionStore } from '@/lib/session/store';
import { signOut } from '@/lib/session/sign-out';

import { MEMBER_ID } from '../support/server';

const STORE = 'query-cache.v1';
const PHONE = '+55 11 98765-4321';
const EVENT_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const LIST = getListEventsQueryKey();
const DETAIL = getGetEventQueryKey(EVENT_ID);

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

/** Every kind of query the app will have (CS-003 plan section 6.3). */
function seed(client: QueryClient) {
  const all: [readonly unknown[], unknown][] = [
    [LIST, { items: [event], next_cursor: null }],
    [getListEventsQueryKey({ limit: 10 }), { items: [event], next_cursor: null }],
    [DETAIL, { ...event, organizer_phone: PHONE }],
    [['/api/v1/config'], { support_contact: PHONE }],
    [['/api/v1/me'], { name: 'Maria', phone: PHONE, email: 'maria@example.org' }],
    [
      getListMyRidesQueryKey(),
      { items: [{ first_name: 'Paulo', phone: PHONE, pickup_point: point }] },
    ],
    [['/api/v1/me/inbox'], { items: [{ kind: 'booking', body: PHONE }] }],
    [['/api/v1/me/export'], { profile: { name: 'Maria', phone: PHONE } }],
    [['/api/v1/me/location'], { area_point: point }],
    [['/api/v1/me/notification-preferences'], { push: true }],
    [[`/api/v1/events/${EVENT_ID}/offers/nearby`, point], { items: [{ distance_km: 2, point }] }],
    [[`/api/v1/events/${EVENT_ID}/requests/nearby`], { items: [{ point }] }],
    [['/api/v1/bookings/1'], { id: 1, name: 'Paulo' }],
    [['/api/v1/bookings/1/reveal'], { phone: PHONE, pickup_point: point, vehicle: 'Gol' }],
    [['reveal', '1'], { phone: PHONE }],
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

it('stores events only, with nothing that finds or reaches a person', async () => {
  const client = newClient();
  seed(client);
  const stored = await save(client);
  const { clientState } = JSON.parse(stored) as { clientState: ReturnType<typeof dehydrate> };
  expect(clientState.queries.map(({ queryKey }) => queryKey)).toEqual([
    LIST,
    getListEventsQueryKey({ limit: 10 }),
    DETAIL,
  ]);
  expect(stored).not.toMatch(
    /reveal|nearby|location|booking|phone|point|Maria|Paulo|example\.org/i,
  );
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
  expect(restored.getQueryCache().getAll()).toHaveLength(3);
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
