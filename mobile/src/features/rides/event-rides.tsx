import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import type { BookingRead, EventRides as Rides } from '@/api/generated/model';
import { useMyRides, useNow, type EventRidesSlot } from '@/features/events';
import { Crossroads, Filter, TextRow } from '@/ui';

import { useDriverName } from './offer-row';
import { OffersNearby } from './offers-nearby';
import { useRidesOf } from './queries';
import { RequestsNearby } from './requests-nearby';
import { freeLegs, isActive, isInvitation, isOpenOffer, takesPassengers, waitsForMe } from './ride';
import { toBooking, toManage, toNewOffer, toNewRequest, toRequest } from './routes';

const SIDES = ['nearby', 'requests'] as const;
type Side = (typeof SIDES)[number];

/** The part of S-31 below the event: what I have, what I can choose, and who else is going. */
export function EventRides({ event, onClosed }: EventRidesSlot) {
  const { t } = useTranslation(['rides', 'ui']);
  const router = useRouter();
  const now = useNow();
  const [side, setSide] = useState<Side>(SIDES[0]);
  const isKnown = useMyRides().data !== undefined;
  const mine = useRidesOf(event.id);
  const free = freeLegs(mine);
  const [leg] = free;
  const ask = () => router.push(toNewRequest(event.id));
  const need =
    free.length === 1 && leg
      ? t('rides:event.needFor', { leg: t(`ui:directionSpoken.${leg}`) })
      : t('rides:event.need');
  // Not before my rides are known: a choice could offer what I already have.
  const canAsk = isKnown && free.length > 0;
  const isDriver = mine?.offers.some((offer) => takesPassengers(offer, now)) === true;
  return (
    <>
      {mine && <Mine rides={mine} />}
      {canAsk && (
        <Crossroads
          left={{ label: need, onPress: ask }}
          right={{
            label: t('rides:event.offer'),
            onPress: () => router.push(toNewOffer(event.id)),
          }}
        />
      )}
      {isDriver && (
        <Filter<Side>
          label={t('rides:event.choose')}
          value={side}
          onChange={setSide}
          options={SIDES.map((value) => ({ value, label: t(`rides:${value}.heading`) }))}
        />
      )}
      {isDriver && side === 'requests' ? (
        <RequestsNearby event={event} onClosed={onClosed} />
      ) : (
        <OffersNearby event={event} onClosed={onClosed} onAsk={canAsk ? ask : undefined} />
      )}
    </>
  );
}

const statusOf = (booking: BookingRead) =>
  isInvitation(booking) ? 'invited' : booking.status === 'accepted' ? 'accepted' : 'pending';

/** The way to each thing I offer, asked for, was invited to or have. */
function Mine({ rides }: { rides: Rides }) {
  const { t } = useTranslation(['rides', 'ui']);
  const router = useRouter();
  const nameOf = useDriverName();
  const bookings = rides.bookings.filter(isActive);
  const requests = rides.requests.filter(({ status }) => status === 'open');
  const offers = rides.offers.filter(isOpenOffer);
  if (offers.length + bookings.length + requests.length === 0) return null;
  const detail = (direction: Rides['requests'][number]['direction'], status: string) =>
    t('rides:event.detail', { direction: t(`ui:direction.${direction}`), status });
  return (
    <View>
      {offers.map((offer) => {
        const waiting = offer.bookings.filter(waitsForMe).length;
        const status =
          waiting > 0
            ? t('rides:manage.toAnswer', { count: waiting })
            : t('rides:manage.taken', { taken: offer.seats_taken, total: offer.seats_total });
        return (
          <TextRow
            key={offer.id}
            label={t('rides:event.mine.offer')}
            detail={detail(offer.direction, status)}
            tag={waiting > 0}
            onPress={() => router.push(toManage(offer.id))}
          />
        );
      })}
      {bookings.map((booking) => {
        const invited = isInvitation(booking);
        const name = nameOf(booking.counterpart);
        return (
          <TextRow
            key={booking.id}
            label={t(`rides:event.mine.${invited ? 'invitation' : 'booking'}`, { name })}
            detail={detail(booking.direction, t(`rides:event.status.${statusOf(booking)}`))}
            onPress={() => router.push(toBooking(booking.id))}
          />
        );
      })}
      {requests.map(({ id, direction }) => (
        <TextRow
          key={id}
          label={t('rides:event.mine.request')}
          detail={detail(direction, t('rides:event.status.open'))}
          onPress={() => router.push(toRequest(id))}
        />
      ))}
    </View>
  );
}
