import { onlineManager } from '@tanstack/react-query';
import { act, screen, userEvent } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { http, HttpResponse } from 'msw';
import { AppState, type AppStateStatus } from 'react-native';

import type {
  BookingRead,
  EventRides,
  NearbyOfferPublic,
  NearbyRequestPublic,
  RevealRead,
  RevealToDriver,
  RevealToPassenger,
} from '@/api/generated/model';
import { setAnalyticsAllowed } from '@/lib/analytics';
import { queryClient } from '@/lib/query/client';
import { useSessionStore } from '@/lib/session/store';
import { ICON_MAX_SCALE } from '@/ui/theme/theme';

import { pretendBuild } from './env';
import { event, id, NOW } from './rides';
import { problem, server, url } from './server';
import { signedInAs } from './session';
import { cutTexts, loadUiFirst, nodesOf, setFontScale, smallTargets, type Node } from './ui';

export const WORSHIP = event(1, '2027-01-10');
/** Where the phone is and what the member marks: exact, so nothing may ever show or keep it. */
export const EXACT = { lat: -10.482345, lng: -20.241234 };
/** What the API answers: the centre of a region. */
export const AREA = { lat: -10.483887, lng: -20.242112 };

export const nearby = (n: number, changes: Partial<NearbyOfferPublic> = {}): NearbyOfferPublic => ({
  id: id(n),
  departure_at: '2027-01-10T08:15:00-03:00',
  direction: 'round_trip',
  distance_m: 2100,
  driver: { first_name: 'Marcos', tile: 66 },
  notes: null,
  origin_area_point: { lat: -10.501874, lng: -20.250257 },
  seats_left: 3,
  ...changes,
});

export const REVEAL: RevealToPassenger = {
  role: 'passenger',
  name: 'Marcos Andrade',
  phone: '+5511987654321',
  vehicle_description: 'Gol prata, placa final 42',
};

/** What only the driver of a confirmed passenger sees. The place is exact. */
export const MEETING = { lat: -10.497531, lng: -20.263579 };
export const REVEAL_TO_DRIVER: RevealToDriver = {
  role: 'driver',
  phone: '+5511912345678',
  pickup_point: MEETING,
};

export const nearbyRequest = (
  n: number,
  changes: Partial<NearbyRequestPublic> = {},
): NearbyRequestPublic => ({
  id: id(n),
  accompanying_minors: 2,
  direction: 'round_trip',
  distance_m: 1900,
  notes: null,
  passenger: { first_name: 'José', tile: 21 },
  pickup_area_point: { lat: -10.501874, lng: -20.250257 },
  seats_needed: 3,
  ...changes,
});

export interface Call {
  method: string;
  path: string;
  key: string | null;
  body: unknown;
}

/** The API as one member sees it. Tests change its fields, and read the `calls` that change it. */
export class FakeApi {
  area: typeof AREA | null = AREA;
  changesLeft = 3;
  offers: NearbyOfferPublic[] = [];
  rides: EventRides[] = [];
  bookings: BookingRead[] = [];
  requests: NearbyRequestPublic[] = [];
  reveal: RevealRead = REVEAL;
  /** Every search, as it was asked. */
  searches: string[] = [];
  reveals = 0;
  calls: Call[] = [];

  constructor() {
    const items = (list: unknown[]) => HttpResponse.json({ items: list, next_cursor: null });
    server.use(
      http.get(url('/api/v1/events'), () => items([WORSHIP])),
      http.get(url('/api/v1/events/:id'), ({ params }) =>
        params.id === WORSHIP.id ? HttpResponse.json(WORSHIP) : problem(404, 'event-not-found'),
      ),
      http.get(url('/api/v1/me/rides'), ({ request }) => {
        const past = new URL(request.url).searchParams.get('past') === 'true';
        const isPast = ({ event: { is_active, ends_at } }: EventRides) =>
          !is_active || new Date(ends_at) <= new Date();
        return items(this.rides.filter((rides) => isPast(rides) === past));
      }),
      http.get(url('/api/v1/me/location'), () =>
        HttpResponse.json({ area_point: this.area, changes_left_today: this.changesLeft }),
      ),
      http.get(url('/api/v1/events/:id/offers/nearby'), ({ request }) => {
        this.searches.push(new URL(request.url).search);
        return HttpResponse.json({ items: this.offers });
      }),
      http.get(url('/api/v1/events/:id/requests/nearby'), () =>
        HttpResponse.json({ items: this.requests }),
      ),
      http.get(url('/api/v1/bookings/:id'), ({ params }) => {
        const found = this.bookings.find((one) => one.id === params.id);
        return found ? HttpResponse.json(found) : problem(404, 'booking-not-found');
      }),
      http.get(url('/api/v1/bookings/:id/reveal'), () => {
        this.reveals += 1;
        return HttpResponse.json(this.reveal);
      }),
    );
  }

  /** Answers a change, and notes what was sent. */
  on(
    method: 'post' | 'put' | 'patch' | 'delete',
    path: string,
    answer: (call: Call) => Response | Promise<Response> | object,
  ) {
    server.use(
      http[method](url(path), async ({ request }) => {
        const text = await request.text();
        const call = {
          method,
          path: new URL(request.url).pathname,
          key: request.headers.get('Idempotency-Key'),
          body: text === '' ? null : (JSON.parse(text) as unknown),
        };
        this.calls.push(call);
        const result = await answer(call);
        return result instanceof Response ? result : HttpResponse.json(result);
      }),
    );
  }
}

/** An answer that waits until the test lets it go. */
export function held() {
  let release = () => undefined as void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release: () => act(async () => release()) };
}

/** Once the app is open: a build that measures, and a member who agreed. Resolves to the way back. */
export async function measured(): Promise<() => Promise<void>> {
  const restore = pretendBuild('preview', false);
  // The app follows the session.
  await act(async () => useSessionStore.setState({ analyticsAllowed: true }));
  await setAnalyticsAllowed(true);
  return async () => {
    await setAnalyticsAllowed(false);
    restore();
  };
}

// Only the date: everything else still runs on real timers.
const REAL = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'queueMicrotask',
  'nextTick',
  'performance',
  'hrtime',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
] as const;

export const open = (initialUrl: string) => renderRouter('./app', { initialUrl });
export const button = (name: string | RegExp) => screen.findByRole('button', { name });
export const heading = (name: string) => screen.findByRole('header', { name });
export const press = async (name: string | RegExp) => userEvent.press(await button(name));
export const online = (value: boolean) => act(async () => onlineManager.setOnline(value));
/** Time goes by. The router's test library makes all timers wait for the test. */
export const later = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));
export const settle = () => later(50);

/** The phone tells the app that it was left, or opened again. */
export const appIs = (state: AppStateStatus) =>
  act(async () =>
    jest.mocked(AppState.addEventListener).mock.calls.forEach(([, listener]) => listener(state)),
  );

/** One phone of an approved member on the Tuesday before the event, for a whole test file. */
export function asPassenger(): { api: FakeApi } {
  // Whole flows, measured for coverage on a busy machine.
  jest.setTimeout(30_000);
  const phone = {} as { api: FakeApi };
  loadUiFirst(async () => {
    phone.api = new FakeApi();
    await signedInAs('approved');
    const view = await open(`/event/${WORSHIP.id}`);
    await heading(WORSHIP.title);
    return view;
  });
  beforeEach(async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: [...REAL] });
    phone.api = new FakeApi();
    await signedInAs('approved');
  });
  afterEach(() => {
    setFontScale(1);
    queryClient.clear();
    jest.useRealTimers();
  });
  return phone;
}

export const drawn = (type: string): Node[] =>
  nodesOf(screen.toJSON()).filter((node) => node.type === type);

/** What the member reads, in this order. */
export const texts = (): string[] =>
  drawn('Text').map(({ children }) =>
    (children ?? []).map((child) => (typeof child === 'string' ? child : '')).join(''),
  );

/** The map of the picker comes to rest at this place. */
export const moveMapTo = ({ lat, lng }: { lat: number; lng: number }, latitudeDelta = 0.01) =>
  act(async () => {
    // Not the maps of regions on the page below, which can be touched.
    const map = drawn('GoogleMap')
      .filter(({ props }) => props.onRegionChangeComplete && !props.onPress)
      .at(-1);
    (map?.props.onRegionChangeComplete as (region: object) => void)({
      latitude: lat,
      longitude: lng,
      latitudeDelta,
      longitudeDelta: latitudeDelta,
    });
  });

/** What lies over a screen is looked at on its own. */
const withoutOverlay = (node: Node): Node => ({
  ...node,
  children: (node.children ?? []).flatMap((child): (Node | string)[] =>
    typeof child === 'string' ? [child] : child.type === 'Modal' ? [] : [withoutOverlay(child)],
  ),
});

/** Nothing is cut and everything is easy to touch, at twice the text size. */
export async function expectRoomForLargeText(width: number) {
  await act(async () => setFontScale(2, width));
  // What scrolls is not cut by the size of the part that scrolls it.
  const trees = drawn('RCTScrollView').flatMap((node) => withoutOverlay(node).children ?? []);
  expect(trees.length).toBeGreaterThan(0);
  for (const tree of trees) {
    expect(cutTexts(tree as never, ICON_MAX_SCALE)).toEqual([]);
    expect(smallTargets(tree as never)).toEqual([]);
  }
}
