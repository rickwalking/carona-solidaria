import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { cancelRequest } from '@/api/generated/endpoints';
import type { EventRides, RequestRead } from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import {
  DataMessage,
  isUnreachable,
  NothingYet,
  useMyRides,
  useNow,
  usePullToRefresh,
} from '@/features/events';
import { AppText, ErrorText, Heading, Screen, Signpost, space } from '@/ui';

import { ConfirmAction } from './confirm-action';
import { useWhen } from './facts';
import { Invitation } from './invitation';
import { peopleOf, peopleText } from './people';
import { useRideAction } from './queries';
import { bookingFor, contactEndsAt, isInvitation } from './ride';
import { toBooking } from './routes';
import { SentMessage } from './sent-message';

/** S-44 */
export function RequestScreen() {
  const { t } = useTranslation(['rides', 'events', 'errors']);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const rides = useMyRides();
  const refreshControl = usePullToRefresh([rides]);
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  const mine = rides.data?.items.find(({ requests }) => requests.some((one) => one.id === id));
  const request = mine?.requests.find((one) => one.id === id);
  if (mine && request) return <Request rides={mine} request={request} onBack={onBack} />;
  // Right after it was sent, the list may not have it yet.
  const mayCome = rides.data === undefined || rides.isFetching;
  return (
    <Screen
      title={t('rides:request.title')}
      onBack={onBack}
      refreshControl={refreshControl}
      message={rides.data && <DataMessage events={rides} />}
      content={
        mayCome ? (
          <NothingYet
            query={{ ...rides, data: undefined }}
            what="rides"
            offlineText={t('events:offline.rides')}
          />
        ) : (
          !isUnreachable(rides) && <ErrorText>{t('errors:ride-gone')}</ErrorText>
        )
      }
    />
  );
}

interface RequestProps {
  rides: EventRides;
  request: RequestRead;
  onBack: () => void;
}

function Request({ rides, request, onBack }: RequestProps) {
  const { t } = useTranslation(['rides', 'ui', 'errors']);
  const router = useRouter();
  const query = useMyRides();
  const refreshControl = usePullToRefresh([query]);
  const when = useWhen(rides.event);
  const isOver =
    contactEndsAt(rides.event, request.direction) <= useNow() || !rides.event.is_active;
  const open = request.status === 'open';
  const invitations = rides.bookings.filter(
    (booking) => booking.request_id === request.id && isInvitation(booking),
  );
  const booking = bookingFor(request, rides.bookings);
  const see = (id: string) => router.push(toBooking(id));
  const cancel = useRideAction(
    (_: void, options) => cancelRequest(request.id, options),
    () => undefined,
  );
  return (
    <Screen
      title={t('rides:request.title')}
      onBack={onBack}
      refreshControl={refreshControl}
      message={
        <>
          <DataMessage events={query} />
          <SentMessage>{t('rides:request.sent')}</SentMessage>
        </>
      }
      content={
        <>
          <View style={{ gap: space.xs }}>
            <AppText variant="head">{t(`rides:request.status.${request.status}`)}</AppText>
            <AppText>
              {[
                t(`ui:direction.${request.direction}`),
                peopleText(t, peopleOf(request.seats_needed, request.accompanying_minors)),
              ].join(' · ')}
            </AppText>
          </View>
          {request.notes !== null && request.notes !== '' && (
            <View>
              <Heading>{t('rides:offer.notes')}</Heading>
              <AppText>{request.notes}</AppText>
            </View>
          )}
          {request.status === 'matched' && booking && (
            <Signpost label={t('rides:request.seeBooking')} onPress={() => see(booking.id)} />
          )}
          {open && !isOver && invitations.length === 0 && (
            <AppText>{t('rides:request.none')}</AppText>
          )}
          {!isOver &&
            invitations.map((invitation) => (
              <Invitation
                key={invitation.id}
                booking={invitation}
                onAccepted={({ id }) => see(id)}
              />
            ))}
          {open && !isOver && (
            <ConfirmAction
              label={t('rides:request.cancel')}
              consequence={t('rides:request.cancelText')}
              busy={cancel.busy}
              error={cancel.error && t(problemMessageKey(cancel.error, 'ride'))}
              onConfirm={() => void cancel.run()}
            />
          )}
        </>
      }
    >
      <AppText color="onHeader">{rides.event.title}</AppText>
      <AppText color="onHeader">{when}</AppText>
    </Screen>
  );
}
