import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { cancelBooking } from '@/api/generated/endpoints';
import type { BookingRead } from '@/api/generated/model';
import { ApiProblem, problemMessageKey } from '@/api/problem';
import { DataMessage, NothingYet, useEvent, useNow, usePullToRefresh } from '@/features/events';
import { track } from '@/lib/analytics';
import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import { formatMoment } from '@/lib/format';
import type { CachedEvent } from '@/lib/query/persistence';
import {
  AppText,
  DevotionalText,
  ErrorText,
  layout,
  Pair,
  ProgressLine,
  Screen,
  space,
  useTextScale,
  useTheme,
  type PairSituation,
} from '@/ui';

import { ConfirmAction } from './confirm-action';
import { Contact } from './contact';
import { useFacts, useWhen } from './facts';
import { Invitation } from './invitation';
import { useDriverName } from './offer-row';
import { peopleOf, peopleText } from './people';
import { endingOf, situationOf } from './progress';
import { isId, useBooking, useKeepBooking, useRideAction } from './queries';
import { contactEndsAt, departureOf, isInvitation, isLate } from './ride';
import { SentMessage } from './sent-message';
import { useYou } from './use-you';

/** S-45, as the passenger sees it. The contact of a passenger is for S-41 (CS-018). */
export function BookingScreen() {
  const { t } = useTranslation(['rides', 'errors']);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useBooking(id);
  const event = useEvent(query.data?.event_id ?? '');
  const refreshControl = usePullToRefresh([query]);
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  const isGone =
    !isId(id) ||
    (query.error instanceof ApiProblem && query.error.status === 404) ||
    (event.error instanceof ApiProblem && event.error.status === 404);
  if (!isGone && query.data && event.data) {
    return <Booking booking={query.data} event={event.data} query={query} onBack={onBack} />;
  }
  return (
    <Screen
      title={t('rides:booking.title')}
      onBack={onBack}
      refreshControl={refreshControl}
      content={
        isGone ? (
          <ErrorText>{t('errors:ride-gone')}</ErrorText>
        ) : (
          <NothingYet
            query={query.data ? event : query}
            what="rides"
            offlineText={t('rides:booking.offline')}
          />
        )
      }
    />
  );
}

interface BookingProps {
  booking: BookingRead;
  event: CachedEvent;
  query: ReturnType<typeof useBooking>;
  onBack: () => void;
}

function Booking({ booking, event, query, onBack }: BookingProps) {
  const { t } = useTranslation(['rides', 'errors', 'ui']);
  const now = useNow();
  const when = useWhen(event);
  const facts = useFacts();
  const refreshControl = usePullToRefresh([query]);
  const name = useDriverName()(booking.counterpart);
  const devotional = useConfigStore(({ config }) => devotionalFor(config, 'confirmation'));
  const keep = useKeepBooking();
  const { status, role } = booking;
  const isOver = contactEndsAt(event, booking.direction) <= now;
  const isConfirmed = status === 'accepted' && !isOver && event.is_active;
  const isOpen = isConfirmed || (status === 'pending' && !isOver && event.is_active);
  const cancel = useRideAction(
    (_: void, request) => cancelBooking(booking.id, request),
    (answer) => {
      keep(answer);
      track('booking_cancelled', { by: role, late: isLate(booking, new Date()) });
    },
  );
  const isPending = status === 'pending';
  return (
    <Screen
      title={event.title}
      onBack={onBack}
      refreshControl={refreshControl}
      message={
        <>
          <DataMessage events={query} />
          {isPending && <SentMessage>{t('rides:book.sent')}</SentMessage>}
        </>
      }
      content={
        <>
          <Halves
            situation={situationOf(booking, isOver)}
            other={booking.counterpart.tile}
            name={name}
          />
          <Progress booking={booking} over={isOver} />
          <View style={{ gap: space.xs }}>
            <AppText>
              {t(role === 'passenger' ? 'rides:booking.yourDriver' : 'rides:booking.yourPassenger')}
            </AppText>
            <AppText variant="strong">{name}</AppText>
            <AppText>
              {[
                ...facts(booking.direction, departureOf(booking)),
                peopleText(t, peopleOf(booking.seats, booking.accompanying_minors)),
              ].join(' · ')}
            </AppText>
          </View>
          {role === 'passenger' && <Contact bookingId={booking.id} open={isConfirmed} />}
          {(status === 'completed' || (status === 'accepted' && isOver)) && (
            <AppText variant="strong">{t('rides:booking.over')}</AppText>
          )}
          {isOpen && isInvitation(booking) && <Invitation booking={booking} />}
          {isConfirmed && devotional && <DevotionalText {...devotional} />}
          {isOpen && !isInvitation(booking) && (
            <ConfirmAction
              key={status}
              label={t(isPending ? 'rides:booking.cancelRequest' : 'rides:booking.cancel')}
              consequence={t(
                isPending ? 'rides:booking.cancelRequestText' : 'rides:booking.cancelText',
              )}
              warning={
                isLate(booking, now) && now < new Date(booking.departure_at)
                  ? t('rides:confirm.late')
                  : null
              }
              busy={cancel.busy}
              error={cancel.error && t(problemMessageKey(cancel.error, 'ride'))}
              onConfirm={() => void cancel.run()}
            />
          )}
        </>
      }
    >
      <AppText color="onHeader">{when}</AppText>
    </Screen>
  );
}

const RADIUS = 88;

interface HalvesProps {
  situation: PairSituation;
  other: number;
  name: string;
}

/** The two halves with their names. Confirmed, my side runs on from the header. */
function Halves({ situation, other, name }: HalvesProps) {
  const { t } = useTranslation('rides');
  const { colors } = useTheme();
  const { stacked } = useTextScale();
  const you = useYou();
  const isJoined = situation === 'confirmed';
  const names = (
    <View style={styles.names}>
      <AppText variant="strong" color={isJoined && !stacked ? 'onYou' : 'text'}>
        {t('booking.you')}
      </AppText>
      <AppText variant="strong" style={styles.other}>
        {name}
      </AppText>
    </View>
  );
  return (
    <View style={isJoined && styles.wide}>
      {isJoined && <View style={[styles.mySide, { backgroundColor: colors.you }]} />}
      <Pair
        situation={situation}
        you={you}
        other={other}
        name={name}
        radius={RADIUS}
        style={styles.pair}
      />
      {isJoined && !stacked ? <View style={styles.over}>{names}</View> : names}
    </View>
  );
}

function Progress({ booking, over }: { booking: BookingRead; over: boolean }) {
  const { t } = useTranslation('rides');
  const { status, initiated_by, role, created_at, decided_at, cancelled_at } = booking;
  const detail = (date: string | null) =>
    date === null ? {} : { detail: formatMoment(new Date(date)) };
  const first = {
    label: t(initiated_by === role ? 'booking.asked' : 'booking.invited'),
    ...detail(created_at),
  };
  const ending = endingOf(booking);
  if (ending !== null) {
    const last = { label: t(`booking.end.${ending}`), ...detail(cancelled_at ?? decided_at) };
    return <ProgressLine steps={[first, last]} current={1} />;
  }
  const isFinished = status === 'completed' || (status === 'accepted' && over);
  const waiting =
    initiated_by !== role
      ? 'booking.waitingYou'
      : role === 'passenger'
        ? 'booking.waitingDriver'
        : 'booking.waitingAnswer';
  return (
    <View style={{ gap: space.m }}>
      {status === 'pending' && <AppText variant="head">{t(waiting)}</AppText>}
      <ProgressLine
        steps={[
          first,
          { label: t('booking.confirmed'), ...detail(decided_at) },
          { label: t('booking.finished') },
        ]}
        current={isFinished ? 2 : status === 'pending' ? 0 : 1}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // To the edges of the screen, right below the header.
  wide: { marginHorizontal: -layout.screenMargin, marginTop: -space.xl },
  mySide: { position: 'absolute', left: 0, top: 0, bottom: 0, width: '50%' },
  pair: { alignSelf: 'center' },
  names: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: space.m,
    paddingHorizontal: layout.screenMargin,
    paddingVertical: space.s,
  },
  over: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  other: { flexShrink: 1, textAlign: 'right' },
});
