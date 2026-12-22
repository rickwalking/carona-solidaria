import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import type { DehydratedState, QueryKey } from '@tanstack/react-query';
import type {
  PersistedClient,
  PersistQueryClientOptions,
} from '@tanstack/react-query-persist-client';
import * as Application from 'expo-application';
import { z } from 'zod';

import type {
  BookingRead,
  EventRead,
  EventRides,
  EventRidesPage,
  OfferRead,
  RequestRead,
} from '@/api/generated/model';
import { ListMyRidesResponse } from '@/api/generated/zod/caronas/caronas.zod';
import { GetEventResponse, ListEventsResponse } from '@/api/generated/zod/events/events.zod';
import { GetInboxResponse } from '@/api/generated/zod/notifications/notifications.zod';
import { scrubText } from '@/lib/sentry/scrub';

const STORAGE_NAME = 'query-cache.v1';
export const CACHE_MAX_AGE = 24 * 60 * 60_000;

/** An event that was restored from the device has no position: directions need a connection. */
export type CachedEvent = Omit<EventRead, 'venue_point'> & Partial<Pick<EventRead, 'venue_point'>>;

type StoredBooking = Pick<
  BookingRead,
  'id' | 'counterpart' | 'departure_at' | 'direction' | 'initiated_by' | 'role' | 'status'
>;
type StoredOffer = Pick<
  OfferRead,
  'id' | 'departure_at' | 'direction' | 'seats_taken' | 'seats_total' | 'status'
> & { bookings: Pick<BookingRead, 'direction' | 'initiated_by' | 'status'>[] };
type StoredRequest = Pick<RequestRead, 'id' | 'direction' | 'status'>;

/** My rides for one event: what a list says about them, and all that the device keeps. */
export interface CachedRides {
  event: Pick<EventRides['event'], 'id' | 'title' | 'starts_at' | 'ends_at' | 'is_active'>;
  offers: StoredOffer[];
  requests: StoredRequest[];
  bookings: StoredBooking[];
}

export interface CachedRidesPage {
  /** Restored from the device: no details. */
  summary?: true;
  items: CachedRides[];
  next_cursor: string | null;
}

/** From the API, not restored from the device: then it has everything about each ride. */
export const isWhole = (page: CachedRidesPage): page is EventRidesPage => page.summary !== true;

/** The scrubber of the error reports knows what a phone, an email or a position looks like. */
const looksPrivate = (text: string) => scrubText(text) !== text;
const plainText = z.string().refine((text) => !looksPrivate(text));

/** Fields are named one by one: a new field of the API is not stored until it is added here. */
const eventProjection = GetEventResponse.pick({
  id: true,
  starts_at: true,
  ends_at: true,
  is_active: true,
}).extend({
  title: plainText,
  venue_name: plainText,
  description: plainText.nullable().catch(null),
});

const eventsProjection = ListEventsResponse.pick({ next_cursor: true }).extend({
  items: z
    .array(eventProjection.nullable().catch(null))
    .transform((events) => events.filter((event) => event !== null)),
});

const inboxPageProjection = GetInboxResponse.pick({ next_cursor: true, unread_count: true }).extend(
  {
    items: z
      .array(
        GetInboxResponse.shape.items.element
          .pick({
            id: true,
            kind: true,
            ref_type: true,
            ref_id: true,
            created_at: true,
            read_at: true,
          })
          .nullable()
          .catch(null),
      )
      .transform((notices) => notices.filter((notice) => notice !== null)),
  },
);

/** The first page only: kinds, opaque ids and times. The app writes the text when it shows it. */
const inboxProjection = z
  .object({ pages: z.tuple([inboxPageProjection], z.unknown()) })
  .transform(({ pages: [first] }) => ({ pages: [first], pageParams: [null] }));

const ridesItem = ListMyRidesResponse.shape.items.element.shape;
const offerItem = ridesItem.offers.element;
const bookingItem = ridesItem.bookings.element;

/** The first word only, should the API ever send more of the name. */
const firstName = plainText
  .transform((name) => name.trim().split(/\s+/)[0] || null)
  .nullable()
  .catch(null);

/** What the list says offline: rides that are still on, whose they are, when, and how they stand. */
const ridesOfEventProjection = z.object({
  event: ridesItem.event
    .pick({ id: true, starts_at: true, ends_at: true, is_active: true })
    .extend({ title: plainText }),
  offers: z
    .array(
      offerItem
        .pick({
          id: true,
          departure_at: true,
          direction: true,
          seats_taken: true,
          seats_total: true,
          status: true,
        })
        .extend({
          // To count who waits for an answer. Nothing says who they are.
          bookings: z.array(
            offerItem.shape.bookings.element.pick({
              direction: true,
              initiated_by: true,
              status: true,
            }),
          ),
        }),
    )
    .transform((offers) => offers.filter(({ status }) => status === 'open' || status === 'full')),
  requests: z
    .array(ridesItem.requests.element.pick({ id: true, direction: true, status: true }))
    .transform((requests) => requests.filter(({ status }) => status === 'open')),
  bookings: z
    .array(
      bookingItem
        .pick({
          id: true,
          departure_at: true,
          direction: true,
          initiated_by: true,
          role: true,
          status: true,
        })
        .extend({
          counterpart: bookingItem.shape.counterpart
            .pick({ tile: true })
            .extend({ first_name: firstName }),
        }),
    )
    .transform((bookings) =>
      bookings.filter(({ status }) => status === 'pending' || status === 'accepted'),
    ),
});

const ridesProjection = ListMyRidesResponse.pick({ next_cursor: true })
  .extend({
    items: z
      .array(ridesOfEventProjection.nullable().catch(null))
      .transform((items) => items.filter((item) => item !== null)),
  })
  .transform((page) => ({ ...page, summary: true as const }));

/**
 * What may be written to the device, by query key (CS-003 plan section 6.3, ADR 0012). A
 * query that is not here is never stored: nearby lists, areas, bookings and above all the
 * reveal. An entry names every field it keeps.
 * `only`: the query without parameters. My past rides have the same path and are not stored.
 */
const PROJECTIONS: readonly { path: RegExp; schema: z.ZodType; only?: true }[] = [
  { path: /^\/api\/v1\/events$/, schema: eventsProjection },
  { path: /^\/api\/v1\/events\/[^/]+$/, schema: eventProjection },
  { path: /^\/api\/v1\/me\/inbox$/, schema: inboxProjection },
  { path: /^\/api\/v1\/me\/rides$/, schema: ridesProjection, only: true },
];

const projectionFor = ([path, ...parameters]: QueryKey) =>
  typeof path === 'string'
    ? PROJECTIONS.find((entry) => entry.path.test(path) && !(entry.only && parameters.length > 0))
    : undefined;

/** Only allowed queries, only allowed fields, only while they are fresh enough. */
function project(client: PersistedClient): PersistedClient {
  const oldest = Date.now() - CACHE_MAX_AGE;
  const queries: DehydratedState['queries'] = client.clientState.queries.flatMap((query) => {
    const { queryKey, queryHash, dehydratedAt, state } = query;
    const parsed = projectionFor(queryKey)?.schema.safeParse(state.data);
    if (!parsed?.success || state.dataUpdatedAt < oldest) return [];
    return [
      {
        queryKey,
        queryHash,
        dehydratedAt,
        state: {
          data: parsed.data,
          dataUpdateCount: 1,
          dataUpdatedAt: state.dataUpdatedAt,
          error: null,
          errorUpdateCount: 0,
          errorUpdatedAt: 0,
          fetchFailureCount: 0,
          fetchFailureReason: null,
          fetchMeta: null,
          isInvalidated: state.isInvalidated,
          status: 'success' as const,
          fetchStatus: 'idle' as const,
        },
      },
    ];
  });
  return { ...client, clientState: { mutations: [], queries } };
}

/** Grows when the stored cache is thrown away, so nothing late is written or restored. */
let generation = 0;

/** How the cache of one member is kept on the device. */
export function persistOptionsFor(
  memberId: string,
): Omit<PersistQueryClientOptions, 'queryClient'> {
  const mine = generation;
  const isCurrent = () => mine === generation;
  return {
    persister: createAsyncStoragePersister({
      key: STORAGE_NAME,
      storage: {
        getItem: async (name) => {
          const stored = await AsyncStorage.getItem(name);
          return isCurrent() ? stored : null;
        },
        setItem: async (name, value) => {
          if (!isCurrent()) return;
          await AsyncStorage.setItem(name, value);
          // The session may have ended while this was being written.
          if (!isCurrent()) await AsyncStorage.removeItem(name);
        },
        removeItem: (name) => AsyncStorage.removeItem(name),
      },
      serialize: (client) => JSON.stringify(project(client)),
      // Checked again: an update of the app can allow less than the version that wrote it.
      deserialize: (stored) => project(JSON.parse(stored) as PersistedClient),
    }),
    maxAge: CACHE_MAX_AGE,
    // Another version or another member never sees this cache.
    buster: `${Application.nativeApplicationVersion ?? 'unknown'}:${memberId}`,
    dehydrateOptions: {
      shouldDehydrateQuery: ({ queryKey, state }) =>
        state.data !== undefined && projectionFor(queryKey) !== undefined,
      shouldDehydrateMutation: () => false,
    },
    hydrateOptions: { defaultOptions: { queries: { gcTime: CACHE_MAX_AGE } } },
  };
}

export async function clearStoredCache(): Promise<void> {
  generation += 1;
  await AsyncStorage.removeItem(STORAGE_NAME).catch(() => undefined);
}
