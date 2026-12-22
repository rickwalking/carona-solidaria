import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { createOffer } from '@/api/generated/endpoints';
import type { Direction, OfferCreate } from '@/api/generated/model';
import { ApiProblem, NetworkError, problemMessageKey } from '@/api/problem';
import { LEGS, legStatus, NothingYet, useEvent, useMyRides } from '@/features/events';
import { seatsBucket, track } from '@/lib/analytics';
import { askForNotificationsAfterRide } from '@/lib/notifications';
import type { CachedEvent } from '@/lib/query/persistence';
import { ErrorText, Screen } from '@/ui';

import { OfferForm } from './offer-form';
import { isId, useKeepOffer, useRideAction, useRidesOf } from './queries';
import { covers, directionsToDrive } from './ride';
import { toManage } from './routes';

/** S-35 */
export function NewOfferScreen() {
  const { t } = useTranslation(['rides', 'events']);
  const router = useRouter();
  const { event: eventId = '' } = useLocalSearchParams<{ event?: string }>();
  const query = useEvent(eventId);
  const rides = useMyRides();
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  if (query.data && rides.data) return <NewOffer event={query.data} onBack={onBack} />;
  return (
    <Screen
      title={t('rides:offerForm.title')}
      onBack={onBack}
      content={
        isId(eventId) ? (
          // Without my rides the form could offer a way that I already have.
          <NothingYet
            query={query.data ? rides : query}
            what="rides"
            offlineText={t('events:offline.rides')}
          />
        ) : (
          <ErrorText>{t('events:detail.gone')}</ErrorText>
        )
      }
    />
  );
}

/** Why the offer was refused, in the words of S-35 when I have a seat on that way. */
export function useOfferError(eventId: string, context?: 'driver') {
  const { t } = useTranslation(['rides', 'errors', 'ui']);
  const mine = useRidesOf(eventId);
  return (error: Error, direction: Direction): string => {
    const isConflict = error instanceof ApiProblem && error.type === 'role-conflict';
    const riding =
      mine && isConflict
        ? LEGS.find((leg) => covers(direction, leg) && legStatus(mine, leg).kind === 'riding')
        : undefined;
    return riding
      ? t('rides:offerForm.riding', { leg: t(`ui:directionSpoken.${riding}`) })
      : // For a driver that one is about the passenger.
        t(problemMessageKey(error, isConflict ? undefined : context));
  };
}

function NewOffer({ event, onBack }: { event: CachedEvent; onBack: () => void }) {
  const { t } = useTranslation('rides');
  const router = useRouter();
  const textOf = useOfferError(event.id);
  const keep = useKeepOffer();
  const { taken } = directionsToDrive(useRidesOf(event.id));
  const { run, busy, error } = useRideAction(
    (body: OfferCreate, request) => createOffer(event.id, body, request),
    (offer) => {
      const { id, direction, seats_total } = offer;
      keep(offer, event);
      track('offer_created', { direction, seats_bucket: seatsBucket(seats_total) });
      router.replace(toManage(id, 'sent'));
      void askForNotificationsAfterRide();
    },
  );
  return (
    <OfferForm
      title={t('offerForm.title')}
      event={event}
      sendLabel={t('offerForm.send')}
      busy={busy}
      error={(direction) => {
        // The answer was lost, and the rides say now that it was done after all.
        const isMade = error instanceof NetworkError && taken[direction] !== undefined;
        return error && !isMade ? textOf(error, direction) : null;
      }}
      onSend={({ direction, departure, seats, car, notes, origin }) =>
        void run({
          direction,
          departure_at: departure.toISOString(),
          seats_total: seats,
          vehicle_description: car,
          ...(notes !== '' && { notes }),
          ...(origin !== null && { origin_point: origin }),
        })
      }
      onBack={onBack}
    />
  );
}
