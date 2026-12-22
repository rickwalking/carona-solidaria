import type { TFunction } from 'i18next';

import type { BookingRead, EventRides, InboxItemRead } from '@/api/generated/model';
import type { CachedEvent } from '@/lib/query/persistence';

export interface KnownThings {
  events: readonly CachedEvent[];
  rides: readonly EventRides[];
}

function bookingOf(rides: readonly EventRides[], id: string): BookingRead | undefined {
  return rides
    .flatMap(({ bookings, offers }) => [...bookings, ...offers.flatMap((offer) => offer.bookings)])
    .find((booking) => booking.id === id);
}

/**
 * The API stores no text, only a kind and an id (ux-spec section 7.6). When the app knows the
 * event or the booking anyway, the sentence names it; the name itself is never stored.
 */
export function noticeText(
  t: TFunction<'inbox'>,
  { kind, ref_id }: Pick<InboxItemRead, 'kind' | 'ref_id'>,
  { events, rides }: KnownThings,
): string {
  switch (kind) {
    case 'event_published':
    case 'event_rescheduled': {
      const title = events.find((event) => event.id === ref_id)?.title;
      if (title !== undefined) return t(`named.${kind}`, { title });
      break;
    }
    case 'seat_requested':
    case 'ride_invited':
    case 'booking_accepted': {
      const booking = bookingOf(rides, ref_id);
      const name = booking?.counterpart.first_name;
      if (booking === undefined || !name) break;
      if (kind !== 'booking_accepted') return t(`named.${kind}`, { name });
      if (booking.role !== booking.initiated_by) break;
      return t(booking.role === 'driver' ? 'named.invite_accepted' : 'named.request_accepted', {
        name,
      });
    }
  }
  // A newer API can send a kind that this version does not know.
  return t(`kinds.${kind}`, { defaultValue: t('kinds.unknown') });
}
