import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import type { BookingRead, EventRides as Rides } from '@/api/generated/model';
import { useMyRides, type EventRidesSlot } from '@/features/events';
import { Crossroads, OnlineSignpost, TextRow } from '@/ui';

import { useDriverName } from './offer-row';
import { OffersNearby } from './offers-nearby';
import { useRidesOf } from './queries';
import { freeLegs, isActive, isInvitation } from './ride';
import { toBooking, toNewRequest, toRequest } from './routes';

interface EventRidesProps extends EventRidesSlot {
  /** Opens "Ofereço carona" (CS-018). Until then only the passenger's choice shows. */
  onOffer?: () => void;
}

/** The part of S-31 below the event: what I have, what I can choose, and who offers rides. */
export function EventRides({ event, onClosed, onOffer }: EventRidesProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const router = useRouter();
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
  return (
    <>
      {mine && <Mine rides={mine} />}
      {canAsk &&
        (onOffer ? (
          <Crossroads
            left={{ label: need, onPress: ask }}
            right={{ label: t('rides:event.offer'), onPress: onOffer }}
          />
        ) : (
          <OnlineSignpost label={need} onPress={ask} />
        ))}
      <OffersNearby event={event} onClosed={onClosed} onAsk={canAsk ? ask : undefined} />
    </>
  );
}

const statusOf = (booking: BookingRead) =>
  isInvitation(booking) ? 'invited' : booking.status === 'accepted' ? 'accepted' : 'pending';

/** The way to each thing I asked for, was invited to or have. */
function Mine({ rides }: { rides: Rides }) {
  const { t } = useTranslation(['rides', 'ui']);
  const router = useRouter();
  const nameOf = useDriverName();
  const bookings = rides.bookings.filter(isActive);
  const requests = rides.requests.filter(({ status }) => status === 'open');
  if (bookings.length + requests.length === 0) return null;
  const detail = (direction: Rides['requests'][number]['direction'], status: string) =>
    t('rides:event.detail', { direction: t(`ui:direction.${direction}`), status });
  return (
    <View>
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
