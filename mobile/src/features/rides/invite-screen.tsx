import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { inviteRequest } from '@/api/generated/endpoints';
import type {
  Direction,
  InviteCreate,
  NearbyRequestPublic,
  OfferRead,
} from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import { DataMessage, NothingYet, useEvent, useMyRides, useNow } from '@/features/events';
import { useMyLocation } from '@/features/home-area';
import { askForNotificationsAfterRide } from '@/lib/notifications';
import { useIsBlocked } from '@/lib/query/blocked';
import type { CachedEvent } from '@/lib/query/persistence';
import {
  AppText,
  ErrorText,
  HalfFigure,
  Heading,
  layout,
  Notice,
  OfflineMessage,
  OnlineSignpost,
  RegionMap,
  Screen,
  Signpost,
  space,
} from '@/ui';

import { DirectionField, useTakenReasons } from './direction-field';
import { useDistance, useWhen } from './facts';
import { usePassengerName } from './offer-row';
import { peopleOf, peopleSum } from './people';
import {
  isId,
  useKeepBooking,
  useLast,
  useNearbyRequests,
  useRideAction,
  useRidesOf,
} from './queries';
import { directionsToInvite, freeSeatsOf, isOpenOffer, takesPassengers } from './ride';
import { toManage } from './routes';
import { useYou } from './use-you';

/**
 * S-37. The API has no page for the request of somebody else, so it comes from the search, and
 * stays when it leaves the results.
 */
export function InviteScreen() {
  const { t } = useTranslation(['rides', 'errors']);
  const router = useRouter();
  const { id, event: eventId = '' } = useLocalSearchParams<{ id: string; event?: string }>();
  const location = useMyLocation();
  const nearby = useNearbyRequests(eventId);
  const event = useEvent(eventId);
  const rides = useMyRides();
  const isBlocked = useIsBlocked();
  const request = useLast(
    nearby.data?.items.find((item) => item.id === id),
    ({ passenger }) => isBlocked(passenger),
  );
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  if (request && event.data && rides.data) {
    return <Invite request={request} event={event.data} onBack={onBack} />;
  }
  const waitsFor = [event, rides, location, nearby].find(
    ({ data, isPending, fetchStatus, error }) =>
      data === undefined && (fetchStatus !== 'idle' || isPending || error !== null),
  );
  const isNowhere = !isId(id) || !isId(eventId) || location.data?.area_point === null;
  return (
    <Screen
      title={t('rides:invite.title')}
      onBack={onBack}
      content={
        waitsFor && !isNowhere ? (
          <NothingYet query={waitsFor} what="rides" offlineText={t('rides:requests.offline')} />
        ) : (
          <ErrorText>{t('errors:request-closed')}</ErrorText>
        )
      }
    />
  );
}

interface InviteProps {
  request: NearbyRequestPublic;
  event: CachedEvent;
  onBack: () => void;
}

/** My offer may have filled up, left or been cancelled while the page was open. */
const whyNone = (offers: readonly OfferRead[]) =>
  offers.some(({ status }) => status === 'full')
    ? 'errors:driver.offer-full'
    : offers.some(isOpenOffer)
      ? 'errors:driver.offer-departed'
      : 'errors:offer-required';

const HALF = 64;

function Invite({ request, event, onBack }: InviteProps) {
  const { t } = useTranslation(['rides', 'errors', 'ui']);
  const router = useRouter();
  const you = useYou();
  const now = useNow();
  const when = useWhen(event);
  const distance = useDistance();
  const rides = useMyRides();
  const mine = useRidesOf(event.id);
  const keep = useKeepBooking();
  const name = usePassengerName()(request.passenger);
  const { seats_needed: seats, passenger, notes } = request;
  const offers = mine?.offers.filter((offer) => takesPassengers(offer, now)) ?? [];
  const { offerFor, ...choice } = directionsToInvite(request.direction, offers, seats);
  const [chosen, setChosen] = useState<Direction | null>(null);
  const reasons = useTakenReasons(choice);
  // As in the other forms: never another way than the one that was chosen or sent.
  const direction = chosen ?? choice.initial;
  const offer = direction === null ? undefined : offerFor(direction);
  const waiting = mine?.offers
    .flatMap(({ bookings }) => bookings)
    .find((booking) => booking.request_id === request.id && booking.status === 'pending');
  const reason =
    direction === null || !offer
      ? t(offers.length > 0 ? 'errors:direction-mismatch' : whyNone(mine?.offers ?? []))
      : freeSeatsOf(offer) < seats
        ? t('rides:people.full', { count: freeSeatsOf(offer) })
        : reasons[direction];

  const { run, busy, error } = useRideAction(
    (body: InviteCreate, options) => inviteRequest(request.id, body, options),
    (booking) => {
      keep(booking);
      router.replace(toManage(booking.offer_id, 'invited'));
      void askForNotificationsAfterRide();
    },
  );
  const send = () => {
    if (!offer || direction === null || reason !== undefined) return;
    setChosen(direction);
    void run({ offer_id: offer.id, direction });
  };
  return (
    <Screen
      title={name}
      onBack={onBack}
      figureSize={2 * HALF}
      figure={(size) => (
        <HalfFigure
          tile={passenger.tile}
          side="right"
          radius={size / 2}
          style={{ marginRight: -layout.screenMargin }}
        />
      )}
      message={<OfflineMessage updatedAt={null} />}
      content={
        <>
          <DataMessage events={rides} />
          <View style={{ gap: space.xs }}>
            <AppText variant="head">
              {peopleSum(t, peopleOf(seats, request.accompanying_minors))}
            </AppText>
            <AppText variant="strong">{t(`ui:direction.${request.direction}`)}</AppText>
            <AppText variant="strong">{distance(request.distance_m / 1000)}</AppText>
          </View>
          {notes !== null && notes !== '' && (
            <View>
              <Heading>{t('rides:offer.notes')}</Heading>
              <AppText>{notes}</AppText>
            </View>
          )}
          <View style={styles.map}>
            <RegionMap
              still
              regions={[
                {
                  id: request.id,
                  name,
                  point: request.pickup_area_point,
                  distanceKm: request.distance_m / 1000,
                },
              ]}
            />
          </View>
          <AppText>{t('rides:invite.region')}</AppText>
          {waiting ? (
            <>
              <AppText variant="strong">{t('rides:invite.waiting')}</AppText>
              <Signpost
                label={t('rides:invite.seeOffer')}
                onPress={() => router.push(toManage(waiting.offer_id))}
              />
            </>
          ) : (
            <>
              {direction !== null && (
                <DirectionField choice={choice} value={direction} onChange={setChosen} />
              )}
              <Notice you={you} other={{ tile: passenger.tile, name }}>
                {t('rides:invite.privacy')}
              </Notice>
              <OnlineSignpost
                label={t('rides:invite.send')}
                busy={busy}
                error={error && t(problemMessageKey(error, 'driver'))}
                {...(reason !== undefined && { disabled: true, reason })}
                onPress={send}
              />
            </>
          )}
        </>
      }
    >
      <AppText color="onHeader">{event.title}</AppText>
      <AppText color="onHeader">{when}</AppText>
    </Screen>
  );
}

const styles = StyleSheet.create({ map: { minHeight: 240 } });
