import { useLocalSearchParams, useRouter } from 'expo-router';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { updateOffer } from '@/api/generated/endpoints';
import type { OfferRead, OfferUpdate } from '@/api/generated/model';
import { isOutcomeUnknown } from '@/api/use-idempotent-mutation';
import { useEvent, useNow } from '@/features/events';
import type { CachedEvent } from '@/lib/query/persistence';
import { ErrorText, Screen } from '@/ui';

import { NoOfferOfMine } from './manage-offer-screen';
import { useOfferError } from './new-offer-screen';
import { OfferForm, type OfferValues } from './offer-form';
import { useKeepOffer, useMyOffer, useRideAction } from './queries';
import { isRunning } from './ride';
import { toManage } from './routes';

/** S-42 */
export function EditOfferScreen() {
  const { t } = useTranslation(['rides', 'errors']);
  const router = useRouter();
  const now = useNow();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { mine, offer, waitsFor } = useMyOffer(id);
  const withPlace = useEvent(mine?.event.id ?? '').data;
  // The place comes with the event only. The times of my rides are newer, as on S-41.
  const event = mine && { ...withPlace, ...mine.event };
  const onBack = () => (router.canGoBack() ? router.back() : router.replace(toManage(id)));
  if (!event || !offer) return <NoOfferOfMine waitsFor={waitsFor} onBack={onBack} />;
  if (!event.is_active || !isRunning(offer, now)) {
    const why = !event.is_active
      ? 'errors:event-closed'
      : offer.status === 'cancelled'
        ? 'errors:driver.offer-closed'
        : 'errors:driver.offer-departed';
    return (
      <Screen
        title={t('rides:offerForm.editTitle')}
        onBack={onBack}
        content={<ErrorText>{t(why)}</ErrorText>}
      />
    );
  }
  return <EditOffer key={offer.id} offer={offer} event={event} onBack={onBack} />;
}

/**
 * Only what is different. The API tells the passengers when the time or the place is in it.
 * `sent`: what an earlier try may have changed, although its answer was lost.
 */
function changesOf(offer: OfferRead, values: OfferValues, sent: OfferUpdate): OfferUpdate {
  const { direction, departure, seats, car, notes, origin } = values;
  const isMoved = departure.getTime() !== Date.parse(offer.departure_at);
  return {
    ...((direction !== offer.direction || 'direction' in sent) && { direction }),
    ...((isMoved || 'departure_at' in sent) && { departure_at: departure.toISOString() }),
    ...((seats !== offer.seats_total || 'seats_total' in sent) && { seats_total: seats }),
    ...((car !== offer.vehicle_description || 'vehicle_description' in sent) && {
      vehicle_description: car,
    }),
    // Null clears them.
    ...((notes !== (offer.notes ?? '') || 'notes' in sent) && {
      notes: notes === '' ? null : notes,
    }),
    ...(origin !== null && { origin_point: origin }),
  };
}

interface EditOfferProps {
  offer: OfferRead;
  event: Omit<CachedEvent, 'description'>;
  onBack: () => void;
}

function EditOffer({ offer, event, onBack }: EditOfferProps) {
  const { t } = useTranslation('rides');
  const router = useRouter();
  const textOf = useOfferError(event.id, 'driver');
  const keep = useKeepOffer();
  const { run, busy, error } = useRideAction(
    (body: OfferUpdate, request) => updateOffer(offer.id, body, request),
    (answer) => {
      keep(answer, event);
      router.dismissTo(toManage(offer.id, 'saved'));
    },
  );
  const sent = useRef<OfferUpdate>({});
  const save = async (changes: OfferUpdate) => {
    const failure = await run(changes);
    if (isOutcomeUnknown(failure)) sent.current = { ...sent.current, ...changes };
  };
  return (
    <OfferForm
      title={t('offerForm.editTitle')}
      event={event}
      offer={offer}
      sendLabel={t('offerForm.save')}
      busy={busy}
      error={(direction) => (error ? textOf(error, direction) : null)}
      onSend={(values, start = offer) => {
        const changes = changesOf(start, values, sent.current);
        if (Object.keys(changes).length === 0) onBack();
        else void save(changes);
      }}
      onBack={onBack}
    />
  );
}
