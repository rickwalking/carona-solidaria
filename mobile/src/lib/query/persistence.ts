import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import type { DehydratedState, QueryKey } from '@tanstack/react-query';
import type {
  PersistedClient,
  PersistQueryClientOptions,
} from '@tanstack/react-query-persist-client';
import * as Application from 'expo-application';
import { z } from 'zod';

import type { EventRead } from '@/api/generated/model';
import { GetEventResponse, ListEventsResponse } from '@/api/generated/zod/events/events.zod';
import { GetInboxResponse } from '@/api/generated/zod/notifications/notifications.zod';
import { scrubText } from '@/lib/sentry/scrub';

const STORAGE_NAME = 'query-cache.v1';
export const CACHE_MAX_AGE = 24 * 60 * 60_000;

/** An event that was restored from the device has no position: directions need a connection. */
export type CachedEvent = Omit<EventRead, 'venue_point'> & Partial<Pick<EventRead, 'venue_point'>>;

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

/**
 * What may be written to the device, by query key (CS-003 plan section 6.3, ADR 0012). A
 * query that is not here is never stored: nearby lists, areas, bookings and above all the
 * reveal. An entry names every field it keeps. CS-019 adds my rides.
 */
const PROJECTIONS: readonly { path: RegExp; schema: z.ZodType }[] = [
  { path: /^\/api\/v1\/events$/, schema: eventsProjection },
  { path: /^\/api\/v1\/events\/[^/]+$/, schema: eventProjection },
  { path: /^\/api\/v1\/me\/inbox$/, schema: inboxProjection },
];

const projectionFor = ([path]: QueryKey) =>
  typeof path === 'string' ? PROJECTIONS.find((entry) => entry.path.test(path)) : undefined;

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
