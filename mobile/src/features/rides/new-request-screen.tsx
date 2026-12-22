import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { createRequest } from '@/api/generated/endpoints';
import type { Direction, RequestCreate } from '@/api/generated/model';
import { NetworkError, problemMessageKey } from '@/api/problem';
import { DataMessage, NothingYet, useEvent, useMyRides } from '@/features/events';
import { useMyLocation } from '@/features/home-area';
import { track } from '@/lib/analytics';
import { askForNotificationsAfterRide } from '@/lib/notifications';
import type { Point } from '@/lib/location';
import type { CachedEvent } from '@/lib/query/persistence';
import { AppText, ErrorText, Notice, OnlineSignpost, Screen, TextField } from '@/ui';

import { DirectionField, useTakenReasons } from './direction-field';
import { useWhen } from './facts';
import { PeopleFields, totalOf } from './people';
import { PlaceField } from './place-field';
import { isId, useRideAction, useRidesOf } from './queries';
import { directionsFor } from './ride';
import { SENT, toRequest } from './routes';
import { useYou } from './use-you';

const NOTES_MAX = 200;

/** S-36 */
export function NewRequestScreen() {
  const { t } = useTranslation(['rides', 'events', 'errors']);
  const router = useRouter();
  const { event: eventId = '' } = useLocalSearchParams<{ event?: string }>();
  const query = useEvent(eventId);
  const rides = useMyRides();
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  if (query.data && rides.data) return <RequestForm event={query.data} onBack={onBack} />;
  return (
    <Screen
      title={t('rides:request.newTitle')}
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

function RequestForm({ event, onBack }: { event: CachedEvent; onBack: () => void }) {
  const { t } = useTranslation(['rides', 'errors']);
  const router = useRouter();
  const you = useYou();
  const when = useWhen(event);
  const rides = useMyRides();
  const location = useMyLocation();
  const choice = directionsFor('round_trip', useRidesOf(event.id), true);
  const [chosen, setChosen] = useState<Direction | null>(null);
  const [people, setPeople] = useState({ adults: 1, children: 0 });
  const [pickup, setPickup] = useState<Point | null>(null);
  const [notes, setNotes] = useState('');
  const [tried, setTried] = useState(false);
  // Never another way than the one I chose or sent, also when it is taken meanwhile: a second
  // try after a lost answer would ask for something else.
  const direction = chosen ?? choice.initial;
  const reasons = useTakenReasons(choice);
  const reason = direction === null ? Object.values(reasons)[0] : reasons[direction];
  const isTaken = direction === null || reason !== undefined;
  const isMissing = pickup === null && location.data?.area_point === null;

  const { run, busy, error } = useRideAction(
    (body: RequestCreate, request) => createRequest(event.id, body, request),
    ({ id, direction: asked }) => {
      track('ride_request_created', { direction: asked });
      router.replace(toRequest(id, SENT));
      void askForNotificationsAfterRide();
    },
  );
  // The answer was lost, and the rides say now that it was done after all. A refusal stays.
  const isMade = isTaken && error instanceof NetworkError;
  const send = () => {
    setTried(true);
    if (direction === null || isTaken || isMissing) return;
    setChosen(direction);
    void run({
      direction,
      seats_needed: totalOf(people),
      accompanying_minors: people.children,
      ...(notes.trim() !== '' && { notes: notes.trim() }),
      ...(pickup !== null && { pickup_point: pickup }),
    });
  };
  return (
    <Screen
      title={t('rides:request.newTitle')}
      onBack={onBack}
      message={<DataMessage events={rides} />}
      content={
        <>
          <DirectionField choice={choice} value={direction} onChange={setChosen} />
          <PeopleFields value={people} onChange={setPeople} />
        </>
      }
      ending={{
        label: t('rides:pickup.continue'),
        content: (
          <>
            <PlaceField
              kind="pickup"
              near={event.venue_point ?? null}
              you={you}
              value={pickup}
              onChange={setPickup}
              error={tried && isMissing ? t('rides:pickup.required') : null}
            />
            <TextField
              label={t('rides:request.notes')}
              help={t('rides:request.notesHelp')}
              value={notes}
              onChangeText={setNotes}
              maxLength={NOTES_MAX}
              multiline
            />
            <Notice you={you}>{t('rides:privacy')}</Notice>
            <OnlineSignpost
              label={t('rides:request.send')}
              busy={busy}
              error={error && !isMade ? t(problemMessageKey(error)) : null}
              {...(isTaken && { disabled: true, reason })}
              onPress={send}
            />
          </>
        ),
      }}
    >
      <AppText color="onHeader">{event.title}</AppText>
      <AppText color="onHeader">{when}</AppText>
    </Screen>
  );
}
