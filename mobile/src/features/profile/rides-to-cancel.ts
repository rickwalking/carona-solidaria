import type { EventRides } from '@/api/generated/model';

/**
 * What the deletion cancels, of my rides to come: `arranged` are the rides I offer and the ones
 * where I have a place; `unanswered` is what still waits for an answer.
 */
export function ridesToCancel(rides: readonly EventRides[]) {
  const offers = rides.flatMap((event) => event.offers);
  const bookings = rides.flatMap((event) => event.bookings);
  const requests = rides.flatMap((event) => event.requests);
  return {
    arranged:
      offers.filter(({ status }) => status === 'open' || status === 'full').length +
      bookings.filter(({ status }) => status === 'accepted').length,
    unanswered:
      bookings.some(({ status }) => status === 'pending') ||
      requests.some(({ status }) => status === 'open'),
  };
}
