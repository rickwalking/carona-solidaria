import type { Query, QueryClient } from '@tanstack/react-query';

import { getListMyRidesQueryKey } from '@/api/generated/endpoints';

const pathOf = ({ queryKey: [path] }: Pick<Query, 'queryKey'>) =>
  typeof path === 'string' ? path : '';

export const isNearby = (query: Query) => /\/(offers|requests)\/nearby$/.test(pathOf(query));
const isBooking = (query: Query) => /^\/api\/v1\/bookings\/[^/]+$/.test(pathOf(query));
const isReveal = (query: Query) => /^\/api\/v1\/bookings\/[^/]+\/reveal$/.test(pathOf(query));

/** After the member's region changed: the searches started from the old one. */
export const refreshNearby = (client: QueryClient): Promise<void> =>
  client.invalidateQueries({ predicate: isNearby });

/** After any change of a ride (CS-003 plan section 6.3). Never the reveal: it is not re-read. */
export async function refreshRides(client: QueryClient): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: getListMyRidesQueryKey() }),
    client.invalidateQueries({ predicate: (query) => isNearby(query) || isBooking(query) }),
  ]);
}

/**
 * Forgets the contact of the other person (ADR 0012): of one booking, or all of them. A screen
 * that still shows it is emptied first, because it would keep its copy.
 */
export function forgetReveals(client: QueryClient, bookingId?: string): void {
  const cache = client.getQueryCache();
  const found = cache.findAll({
    predicate: (query) =>
      isReveal(query) &&
      (bookingId === undefined || pathOf(query) === `/api/v1/bookings/${bookingId}/reveal`),
  });
  for (const query of found) {
    void query.cancel({ silent: true });
    query.reset();
    cache.remove(query);
  }
}
