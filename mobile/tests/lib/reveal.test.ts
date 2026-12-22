import { QueryClient, QueryObserver } from '@tanstack/react-query';

import {
  getGetBookingQueryKey,
  getListMyRidesQueryKey,
  getRevealBookingQueryKey,
} from '@/api/generated/endpoints';
import { forgetRevealsInBackground, REVEAL_IN_BACKGROUND_MS } from '@/lib/query/background';
import { queryClient, REVEAL_POLICY } from '@/lib/query/client';
import { forgetReveals, refreshNearby, refreshRides } from '@/lib/query/rides';
import { signOut } from '@/lib/session/sign-out';

const [ONE, TWO] = [getRevealBookingQueryKey('one'), getRevealBookingQueryKey('two')];
const BOOKING = getGetBookingQueryKey('one');
const NEARBY = ['/api/v1/events/1/offers/nearby', { lat: 1, lng: 2 }];
const RIDES = getListMyRidesQueryKey();

const seed = (client: QueryClient) =>
  [ONE, TWO, BOOKING, NEARBY, RIDES].forEach((key) => client.setQueryData<unknown>(key, { a: 1 }));
const known = (client: QueryClient) =>
  client
    .getQueryCache()
    .findAll({ predicate: ({ state }) => state.data !== undefined })
    .map(({ queryKey }) => queryKey);

beforeEach(() => {
  jest.useFakeTimers();
  // As if a screen showed them: the usual cleaning is not what is tested here.
  for (const key of [ONE, TWO, BOOKING, NEARBY, RIDES]) {
    queryClient.setQueryDefaults(key, { gcTime: Infinity });
  }
  seed(queryClient);
});
afterEach(() => {
  forgetRevealsInBackground('active');
  queryClient.clear();
  jest.useRealTimers();
});

it('forgets one contact, or all of them, and nothing else', () => {
  forgetReveals(queryClient, 'one');
  expect(known(queryClient)).toEqual([TWO, BOOKING, NEARBY, RIDES]);
  forgetReveals(queryClient);
  expect(known(queryClient)).toEqual([BOOKING, NEARBY, RIDES]);
});

it('empties a screen that shows the contact', () => {
  const observer = new QueryObserver(queryClient, { queryKey: ONE, enabled: false });
  const seen = jest.fn();
  const stop = observer.subscribe(({ data }) => seen(data));
  expect(observer.getCurrentResult().data).toEqual({ a: 1 });
  forgetReveals(queryClient, 'one');
  jest.runOnlyPendingTimers();
  expect(seen).toHaveBeenLastCalledWith(undefined);
  expect(observer.getCurrentResult().data).toBeUndefined();
  stop();
});

it('drops an answer that was still on its way', async () => {
  let answer: (value: unknown) => void = () => undefined;
  void queryClient
    .fetchQuery({
      queryKey: ['/api/v1/bookings/three/reveal'],
      queryFn: () => new Promise((r) => (answer = r)),
    })
    .catch(() => undefined);
  await jest.advanceTimersByTimeAsync(0);
  forgetReveals(queryClient);
  answer({ phone: 'late' });
  await jest.advanceTimersByTimeAsync(10);
  expect(queryClient.getQueryData(['/api/v1/bookings/three/reveal'])).toBeUndefined();
});

it('keeps the contact for 2 minutes at most once its screen is closed', () => {
  expect(REVEAL_POLICY.gcTime).toBeLessThanOrEqual(2 * 60_000);
  queryClient.removeQueries({ queryKey: ONE });
  const query = queryClient.getQueryCache().build(queryClient, { queryKey: ONE, ...REVEAL_POLICY });
  query.setData({ a: 1 });
  const observer = new QueryObserver(queryClient, {
    queryKey: ONE,
    enabled: false,
    ...REVEAL_POLICY,
  });
  observer.subscribe(() => undefined)();
  jest.advanceTimersByTime(2 * 60_000 - 1);
  expect(queryClient.getQueryData(ONE)).toBeDefined();
  jest.advanceTimersByTime(2);
  expect(queryClient.getQueryData(ONE)).toBeUndefined();
});

describe('in the background', () => {
  it('forgets every contact after 5 minutes', () => {
    forgetRevealsInBackground('inactive');
    jest.advanceTimersByTime(60_000);
    // Still the same absence.
    forgetRevealsInBackground('background');
    jest.advanceTimersByTime(REVEAL_IN_BACKGROUND_MS - 60_001);
    expect(known(queryClient)).toContainEqual(ONE);
    jest.advanceTimersByTime(1);
    expect(known(queryClient)).toEqual([BOOKING, NEARBY, RIDES]);
  });

  it('forgets them at the return when the phone let nothing run', () => {
    forgetRevealsInBackground('background');
    // The clock goes on, the timers do not.
    jest.setSystemTime(Date.now() + REVEAL_IN_BACKGROUND_MS);
    expect(known(queryClient)).toContainEqual(ONE);
    forgetRevealsInBackground('active');
    expect(known(queryClient)).toEqual([BOOKING, NEARBY, RIDES]);
  });

  it('keeps them through a short look at another app, and starts anew each time', () => {
    for (let times = 0; times < 3; times += 1) {
      forgetRevealsInBackground('background');
      jest.advanceTimersByTime(REVEAL_IN_BACKGROUND_MS - 1);
      forgetRevealsInBackground('active');
    }
    jest.advanceTimersByTime(REVEAL_IN_BACKGROUND_MS);
    expect(known(queryClient)).toContainEqual(ONE);
  });
});

it('forgets them at sign-out, before anything is awaited', async () => {
  const done = signOut('user');
  expect(known(queryClient)).toEqual([]);
  jest.useRealTimers();
  await done;
});

it('reads rides again after a change, but never the contact', async () => {
  const stale = () =>
    queryClient
      .getQueryCache()
      .findAll({ predicate: ({ state }) => state.isInvalidated })
      .map(({ queryKey }) => queryKey);
  await refreshNearby(queryClient);
  expect(stale()).toEqual([NEARBY]);
  await refreshRides(queryClient);
  expect(stale()).toEqual([BOOKING, NEARBY, RIDES]);
});
