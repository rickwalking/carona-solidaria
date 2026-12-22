import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import type { NearbyOfferPublic } from '@/api/generated/model';
import { DataMessage, NothingYet, useEvent, useMyRides } from '@/features/events';
import { useMyLocation } from '@/features/home-area';
import { useIsBlocked } from '@/lib/query/blocked';
import type { CachedEvent } from '@/lib/query/persistence';
import {
  AppText,
  Car,
  ErrorText,
  HalfFigure,
  Heading,
  layout,
  OfflineMessage,
  OnlineSignpost,
  Screen,
  Signpost,
  space,
} from '@/ui';

import { useTakenReasons } from './direction-field';
import { useFacts, useWhen } from './facts';
import { useDriverName } from './offer-row';
import { isId, useLast, useNearbyOffers, useRidesOf } from './queries';
import { departureOf, directionsFor, isActive, isInvitation } from './ride';
import { toBook, toBooking } from './routes';
import { WayBack } from './way-back';

/**
 * The offer of a route. The API has no page for the offer of somebody else, so it comes from the
 * search; a form keeps it when it leaves the results.
 */
export function useOffer() {
  const router = useRouter();
  const { id, event: eventId = '' } = useLocalSearchParams<{ id: string; event?: string }>();
  const location = useMyLocation();
  const nearby = useNearbyOffers(eventId);
  const eventQuery = useEvent(eventId);
  const isBlocked = useIsBlocked();
  const offer = useLast(
    nearby.data?.items.find((item) => item.id === id),
    ({ driver }) => isBlocked(driver),
  );
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  // Without a region there is no search, and so no offer.
  const waitsFor = [eventQuery, location, nearby].find(
    ({ data, isPending, fetchStatus, error }) =>
      data === undefined && (fetchStatus !== 'idle' || isPending || error !== null),
  );
  const isNowhere = !isId(id) || !isId(eventId) || location.data?.area_point === null;
  return { onBack, offer, event: eventQuery.data, waitsFor: isNowhere ? undefined : waitsFor };
}

/** While there is no offer to show: it loads, it could not be loaded, or it is gone. */
export function NoOffer({
  onBack,
  waitsFor,
}: Pick<ReturnType<typeof useOffer>, 'onBack' | 'waitsFor'>) {
  const { t } = useTranslation(['rides', 'errors']);
  return (
    <Screen
      title={t('rides:offer.title')}
      onBack={onBack}
      content={
        waitsFor ? (
          <NothingYet query={waitsFor} what="rides" offlineText={t('rides:offer.offline')} />
        ) : (
          <ErrorText>{t('errors:ride-gone')}</ErrorText>
        )
      }
    />
  );
}

/** S-33 */
export function OfferScreen() {
  const { offer, event, ...state } = useOffer();
  if (!offer || !event) return <NoOffer {...state} />;
  return <Offer offer={offer} event={event} onBack={state.onBack} />;
}

interface OfferProps {
  offer: NearbyOfferPublic;
  event: CachedEvent;
  onBack: () => void;
}

const HALF = 64;
const CAR_LENGTH = 190;

function Offer({ offer, event, onBack }: OfferProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const router = useRouter();
  const name = useDriverName()(offer.driver);
  const facts = useFacts();
  const when = useWhen(event);
  const rides = useMyRides();
  const mine = useRidesOf(event.id);
  const booking = mine?.bookings.find((one) => one.offer_id === offer.id && isActive(one));
  const choice = directionsFor(offer.direction, mine);
  const [reason] = Object.values(useTakenReasons(choice));
  return (
    <Screen
      title={name}
      onBack={onBack}
      figureSize={2 * HALF}
      figure={(size) => (
        <HalfFigure
          tile={offer.driver.tile}
          side="right"
          radius={size / 2}
          style={{ marginRight: -layout.screenMargin }}
        />
      )}
      message={<OfflineMessage updatedAt={null} />}
      content={
        <>
          <DataMessage events={rides} />
          <Car
            driver={name}
            direction={offer.direction}
            offered={Math.max(1, offer.seats_left)}
            taken={offer.seats_left > 0 ? 0 : 1}
            length={CAR_LENGTH}
          />
          <View style={{ gap: space.xs }}>
            {facts(offer.direction, departureOf(offer), offer.distance_m / 1000).map((fact) => (
              <AppText key={fact} variant="strong">
                {fact}
              </AppText>
            ))}
            <WayBack direction={offer.direction} />
            <AppText variant="strong">{t('ui:free', { count: offer.seats_left })}</AppText>
          </View>
          {offer.notes !== null && offer.notes !== '' && (
            <View>
              <Heading>{t('rides:offer.notes')}</Heading>
              <AppText>{offer.notes}</AppText>
            </View>
          )}
          <AppText>{t('rides:offer.trust')}</AppText>
          <AppText>{t('rides:offer.hidden')}</AppText>
          {booking ? (
            <>
              <AppText variant="strong">
                {t(
                  isInvitation(booking)
                    ? 'rides:offer.invited'
                    : booking.status === 'accepted'
                      ? 'rides:offer.confirmed'
                      : 'rides:offer.waiting',
                )}
              </AppText>
              <Signpost
                label={t(
                  booking.status === 'accepted' ? 'rides:offer.seeBooking' : 'rides:offer.see',
                )}
                onPress={() => router.push(toBooking(booking.id))}
              />
            </>
          ) : (
            <OnlineSignpost
              label={t('rides:offer.ask')}
              {...(choice.initial === null && { disabled: true, reason })}
              onPress={() => router.push(toBook(offer.id, event.id))}
            />
          )}
        </>
      }
    >
      <AppText color="onHeader">{event.title}</AppText>
      <AppText color="onHeader">{when}</AppText>
    </Screen>
  );
}
