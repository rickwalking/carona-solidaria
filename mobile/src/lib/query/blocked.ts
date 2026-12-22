import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query';

import { getListMyRidesQueryKey } from '@/api/generated/endpoints';
import type {
  BookingRead,
  Counterpart,
  EventRides,
  NearbyOffers,
  NearbyRequests,
  OfferRead,
} from '@/api/generated/model';

import { forgetReveals, isNearby } from './rides';

/**
 * Whom I blocked a moment ago. The API ends the bookings of the two a little later, and until then
 * it still answers them as active. It never says who is behind a booking, so other bookings are
 * recognised by first name and tile. Two people can share both, so that guess ends soon.
 */
interface Block extends Counterpart {
  booking: string;
  at: number;
}

const GUESS_MS = 2 * 60_000;

/** In the memory of the queries: sign-out clears it, and it is never stored (`persistence.ts`). */
const KEY = ['blocked-now'] as const;
const NOBODY: readonly Block[] = [];

const blocksIn = (client: QueryClient) => client.getQueryData<readonly Block[]>(KEY) ?? NOBODY;

export const useBlockedNow = (): readonly Block[] =>
  useQuery<readonly Block[]>({ queryKey: KEY, queryFn: skipToken, gcTime: Infinity }).data ??
  NOBODY;

const isSame = (block: Block, { first_name, tile }: Counterpart) =>
  first_name !== null &&
  block.first_name === first_name &&
  block.tile === tile &&
  Date.now() - block.at < GUESS_MS;

/** Whether this is somebody I blocked a moment ago. Later the API no longer names them. */
export function useIsBlocked(): (person: Counterpart) => boolean {
  const blocks = useBlockedNow();
  return (person) => blocks.some((block) => isSame(block, person));
}

/** When I blocked the other person of this booking. Null: I did not, as far as this phone knows. */
export const blockedAt = (
  blocks: readonly Block[],
  { id, counterpart }: Pick<BookingRead, 'id' | 'counterpart'>,
): number | null =>
  blocks.find((block) => block.booking === id || isSame(block, counterpart))?.at ?? null;

function withoutBlocked(blocks: readonly Block[], items: EventRides[]): EventRides[] {
  if (blocks.length === 0) return items;
  const isEnding = (booking: BookingRead) =>
    (booking.status === 'pending' || booking.status === 'accepted') &&
    blockedAt(blocks, booking) !== null;
  const cleaned = (offer: OfferRead): OfferRead => {
    const freed = offer.bookings
      .filter((one) => one.status === 'accepted' && isEnding(one))
      .reduce((sum, { seats }) => sum + seats, 0);
    return {
      ...offer,
      bookings: offer.bookings.filter((one) => !isEnding(one)),
      seats_taken: Math.max(0, offer.seats_taken - freed),
    };
  };
  return items.map((rides) => ({
    ...rides,
    offers: rides.offers.map(cleaned),
    bookings: rides.bookings.filter((one) => !isEnding(one)),
  }));
}

/** For every answer with my rides: takes off what a block is about to end. */
export const ridesWithoutBlocked = (client: QueryClient, items: EventRides[]): EventRides[] =>
  withoutBlocked(blocksIn(client), items);

type Nearby = NearbyOffers | NearbyRequests;

/** For every answer of a search: it may have left the API before the block. */
export function nearbyWithoutBlocked<T extends Nearby>(client: QueryClient, nearby: T): T {
  const blocks = blocksIn(client);
  const isShown = (item: Nearby['items'][number]) => {
    const person = 'driver' in item ? item.driver : item.passenger;
    return !blocks.some((block) => isSame(block, person));
  };
  return { ...nearby, items: (nearby.items as Nearby['items'][number][]).filter(isShown) } as T;
}

type RideList = { items: EventRides[] } | EventRides[] | undefined;

const bookingsIn = (list: RideList) =>
  (Array.isArray(list) ? list : (list?.items ?? [])).flatMap(({ bookings, offers }) => [
    ...bookings,
    ...offers.flatMap((offer) => offer.bookings),
  ]);

/** Right after a block: the contact is forgotten, and the person is gone from every list. */
export function hideBlocked(client: QueryClient, { id, counterpart }: BookingRead): void {
  const { first_name, tile } = counterpart;
  // Nothing has to show it for it to stay.
  client.setQueryDefaults(KEY, { gcTime: Infinity });
  const blocks = [...blocksIn(client), { booking: id, first_name, tile, at: Date.now() }];
  client.setQueryData<readonly Block[]>(KEY, blocks);

  forgetReveals(client, id);
  const mine = { queryKey: getListMyRidesQueryKey() };
  for (const [, list] of client.getQueriesData<RideList>(mine)) {
    for (const booking of bookingsIn(list)) {
      if (blockedAt(blocks, booking) !== null) forgetReveals(client, booking.id);
    }
  }
  client.setQueriesData<RideList>(mine, (old) =>
    Array.isArray(old)
      ? withoutBlocked(blocks, old)
      : old && { ...old, items: withoutBlocked(blocks, old.items) },
  );
  client.setQueriesData<Nearby>(
    { predicate: isNearby },
    (old) => old && nearbyWithoutBlocked(client, old),
  );
}

/**
 * After an unblock, which can come before the bookings were ended: the API knows best again. It
 * says only the first name, so everybody of that name is forgotten, and nobody else.
 */
export function forgetBlocked(client: QueryClient, firstName: string | null): void {
  const others = blocksIn(client).filter(({ first_name }) => first_name !== firstName);
  if (others.length === 0) client.removeQueries({ queryKey: KEY });
  else client.setQueryData<readonly Block[]>(KEY, others);
}
