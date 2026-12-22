import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query';

import { getListMyRidesQueryKey } from '@/api/generated/endpoints';
import type {
  BookingRead,
  Counterpart,
  NearbyOffers,
  NearbyRequests,
  OfferRead,
} from '@/api/generated/model';

import type { CachedRides, CachedRidesPage } from './persistence';
import { forgetReveals, isNearby } from './rides';

type CachedOffer = CachedRides['offers'][number];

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

type StoredBooking = CachedOffer['bookings'][number];
type NamedBooking = StoredBooking & Pick<BookingRead, 'id' | 'counterpart' | 'seats'>;

const isActive = ({ status }: Pick<BookingRead, 'status'>) =>
  status === 'pending' || status === 'accepted';

/** What the device keeps of my offers does not say who the passengers are. */
const isNamed = (booking: StoredBooking): booking is NamedBooking => 'counterpart' in booking;

/** The same offer when there is nobody to take off. */
function offerWithout<T extends CachedOffer>(offer: T, isOff: (one: NamedBooking) => boolean): T {
  const off = offer.bookings.filter(isNamed).filter(isOff);
  if (off.length === 0) return offer;
  const freed = off
    .filter(({ status }) => status === 'accepted')
    .reduce((sum, { seats }) => sum + seats, 0);
  return {
    ...offer,
    bookings: offer.bookings.filter((one) => !(isNamed(one) && off.includes(one))),
    seats_taken: Math.max(0, offer.seats_taken - freed),
  };
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * The bookings that the API ends after a block: those that are not over. A way there has happened
 * once the event has ended, and a way back a day later. They stay as they are.
 */
export function withoutBlocked<T extends CachedRides>(blocks: readonly Block[], items: T[]): T[] {
  if (blocks.length === 0) return items;
  const now = Date.now();
  return items.map((rides) => {
    const end = Date.parse(rides.event.ends_at);
    const isEnding = (one: Pick<BookingRead, 'id' | 'counterpart' | 'direction' | 'status'>) =>
      isActive(one) &&
      now < (one.direction === 'to_event' ? end : end + DAY_MS) &&
      blockedAt(blocks, one) !== null;
    return {
      ...rides,
      offers: rides.offers.map((offer) => offerWithout(offer, isEnding)),
      bookings: rides.bookings.filter((one) => !isEnding(one)),
    };
  });
}

/** For every answer with my rides: takes off what a block is about to end. */
export const ridesWithoutBlocked = <T extends CachedRides>(client: QueryClient, items: T[]): T[] =>
  withoutBlocked(blocksIn(client), items);

/** For the page of my offer, which has to lose the person also when the ride has happened. */
export const offerWithoutBlocked = (blocks: readonly Block[], offer: OfferRead): OfferRead =>
  offerWithout(offer, (one) => isActive(one) && blockedAt(blocks, one) !== null);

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

const bookingsIn = ({ items }: CachedRidesPage) =>
  items.flatMap(({ bookings, offers }) => [
    ...bookings,
    ...offers.flatMap((offer) => offer.bookings).filter(isNamed),
  ]);

/** Right after a block: the contact is forgotten, and the person is gone from every list. */
export function hideBlocked(client: QueryClient, { id, counterpart }: BookingRead): void {
  const { first_name, tile } = counterpart;
  // Nothing has to show it for it to stay.
  client.setQueryDefaults(KEY, { gcTime: Infinity });
  const blocks = [...blocksIn(client), { booking: id, first_name, tile, at: Date.now() }];
  client.setQueryData<readonly Block[]>(KEY, blocks);

  forgetReveals(client, id);
  // Also what was restored from the device: it is written there again as it is here.
  const lists = client.getQueriesData<CachedRidesPage>({ queryKey: getListMyRidesQueryKey() });
  for (const [key, list] of lists) {
    if (!list) continue;
    for (const booking of bookingsIn(list)) {
      if (blockedAt(blocks, booking) !== null) forgetReveals(client, booking.id);
    }
    client.setQueryData<CachedRidesPage>(
      key,
      { ...list, items: withoutBlocked(blocks, list.items) },
      // Nothing was loaded: the list is as old as before.
      { updatedAt: client.getQueryState(key)?.dataUpdatedAt },
    );
  }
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
