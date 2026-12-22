import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import {
  acceptBooking,
  cancelBooking,
  cancelOffer,
  declineBooking,
} from '@/api/generated/endpoints';
import type { BookingRead, EventRides, OfferRead } from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import { isOutcomeUnknown } from '@/api/use-idempotent-mutation';
import { DataMessage, NothingYet, useNow, usePullToRefresh } from '@/features/events';
import { track } from '@/lib/analytics';
import { formatDate, isSameDay } from '@/lib/format';
import { askForNotificationsAfterRide } from '@/lib/notifications';
import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import { useBlockedNow } from '@/lib/query/blocked';
import {
  AppText,
  Car,
  DevotionalText,
  ErrorText,
  Heading,
  LineAction,
  OnlineLineAction,
  OnlineSignpost,
  Rule,
  Screen,
  space,
  useTextScale,
} from '@/ui';

import { ConfirmAction } from './confirm-action';
import { fitsEvent } from './departure';
import { useFacts, useWhen } from './facts';
import { usePassengerName } from './offer-row';
import { PassengerContact } from './passenger-contact';
import { Passenger } from './passenger-row';
import {
  useForgetClosed,
  useKeepBooking,
  useKeepCancelledOffer,
  useMyOffer,
  useRideAction,
} from './queries';
import {
  canMarkNoShow,
  canStillCancel,
  departureOf,
  endsWithOffer,
  hasContact,
  isLate,
  isOpenOffer,
  isRunning,
  waitsForMe,
  warnsLate,
} from './ride';
import { toEditOffer, toRepeatOffer, type OfferNews } from './routes';
import { MoreAboutPassenger, NoShow } from './safety-actions';
import { SentMessage } from './sent-message';
import { WayBack } from './way-back';

const CAR_LENGTH = 104;

/** While there is no offer of mine to show: it loads, it could not be loaded, or it is gone. */
export function NoOfferOfMine({
  waitsFor,
  onBack,
}: Pick<ReturnType<typeof useMyOffer>, 'waitsFor'> & { onBack: () => void }) {
  const { t } = useTranslation(['rides', 'errors']);
  return (
    <Screen
      title={t('rides:manage.title')}
      onBack={onBack}
      content={
        waitsFor ? (
          <NothingYet query={waitsFor} what="rides" offlineText={t('rides:manage.offline')} />
        ) : (
          <ErrorText>{t('errors:ride-gone')}</ErrorText>
        )
      }
    />
  );
}

/** S-41 */
export function ManageOfferScreen() {
  const router = useRouter();
  const now = useNow();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { mine, offer, shown, waitsFor } = useMyOffer(id);
  // Here and not with each contact: a passenger who is gone from the list takes the row along.
  useForgetClosed(
    mine && offer
      ? offer.bookings.filter((one) => hasContact(one, mine.event, now)).map((one) => one.id)
      : [],
  );
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  if (!mine || !offer) return <NoOfferOfMine waitsFor={waitsFor} onBack={onBack} />;
  return (
    <Offer key={id} event={mine.event} offer={offer} query={shown} now={now} onBack={onBack} />
  );
}

interface OfferProps {
  event: EventRides['event'];
  offer: OfferRead;
  query: ReturnType<typeof useMyOffer>['shown'];
  now: Date;
  onBack: () => void;
}

/** Why something about a passenger did not work. The passenger may be gone from the list by then. */
interface Refusal {
  id: string;
  /** Of the booking when it was tried. */
  status: BookingRead['status'];
  name: string;
  reason: string;
  /** The answer was lost: it may have worked. */
  isUnknown: boolean;
}

function Offer({ event, offer, query, now, onBack }: OfferProps) {
  const { t } = useTranslation(['rides', 'errors']);
  const router = useRouter();
  const when = useWhen(event);
  const facts = useFacts();
  const nameOf = usePassengerName();
  const refreshControl = usePullToRefresh([query]);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const keepCancelled = useKeepCancelledOffer();
  const cancel = useRideAction(
    (_: void, request) => cancelOffer(offer.id, request),
    () => keepCancelled(offer, (one) => endsWithOffer(one, event, new Date())),
  );
  const { bookings } = offer;
  const canAnswer = event.is_active && isRunning(offer, now);
  const leaves = new Date(offer.departure_at);
  const date = formatDate(leaves).toLowerCase();
  const isBehind = isOpenOffer(offer) && !fitsEvent(event, offer);
  const isEarlier =
    offer.direction !== 'from_event' && !isSameDay(leaves, new Date(event.starts_at));
  const otherDay = isBehind
    ? t(canAnswer ? 'rides:manage.eventMoved' : 'rides:manage.eventMovedLate', { date })
    : isEarlier
      ? t('rides:manage.leavesOn', { date })
      : null;
  const requests = canAnswer ? bookings.filter(waitsForMe) : [];
  const invitations = canAnswer
    ? bookings.filter((one) => one.status === 'pending' && one.initiated_by === 'driver')
    : [];
  const passengers = bookings.filter(
    ({ status }) => status === 'accepted' || status === 'completed',
  );
  const leaving = passengers.filter((one) => endsWithOffer(one, event, now));
  const canCancel = canStillCancel(offer, event, now);
  const refused = bookings.find((one) => one.id === refusal?.id);
  // Something else happened since: what went wrong before says nothing about it.
  const isSame = refused !== undefined && refused.status === refusal?.status;
  const isListed = isSame && [...requests, ...invitations, ...passengers].includes(refused);
  // After a lost answer the ride shows what was done, so there is nothing left to say.
  const isBlocked = useBlockedNow().some((block) => block.booking === refusal?.id);
  const isLost = refusal !== null && !isBlocked && !isListed && (isSame || !refusal.isUnknown);
  const reasonFor = (one: BookingRead) => (isSame && one === refused ? refusal.reason : null);
  const isEmpty = requests.length + invitations.length + passengers.length === 0;
  return (
    <Screen
      title={event.title}
      onBack={onBack}
      refreshControl={refreshControl}
      figureSize={CAR_LENGTH}
      figure={(size) => (
        <Car
          driver={null}
          direction={offer.direction}
          offered={offer.seats_total}
          taken={offer.seats_taken}
          length={size}
        />
      )}
      message={
        <>
          <DataMessage events={query} />
          <News />
        </>
      }
      content={
        <>
          <View>
            <AppText>{facts(offer.direction, departureOf(offer)).join(' · ')}</AppText>
            <WayBack direction={offer.direction} />
            <AppText variant="strong">
              {offer.status === 'cancelled'
                ? t('rides:manage.cancelled')
                : t('rides:manage.taken', { taken: offer.seats_taken, total: offer.seats_total })}
            </AppText>
            {otherDay !== null && <AppText variant="strong">{otherDay}</AppText>}
            {offer.status === 'completed' && <AppText>{t('rides:manage.over')}</AppText>}
          </View>
          {isLost && (
            <ErrorText>
              {t('rides:manage.refused', { name: refusal.name, reason: refusal.reason })}
            </ErrorText>
          )}
          {canAnswer && isEmpty && <AppText>{t('rides:manage.none')}</AppText>}
          {requests.length > 0 && <Heading>{t('rides:manage.requests')}</Heading>}
          {requests.map((booking) => (
            <Request
              key={booking.id}
              booking={booking}
              offer={offer}
              refused={reasonFor(booking)}
              onRefused={setRefusal}
            />
          ))}
          {passengers.length > 0 && <Heading>{t('rides:manage.passengers')}</Heading>}
          {passengers.map((booking) => (
            <Confirmed
              key={booking.id}
              booking={booking}
              open={hasContact(booking, event, now)}
              missable={canMarkNoShow(booking, event, now)}
              now={now}
              refused={reasonFor(booking)}
              onRefused={setRefusal}
            />
          ))}
          {invitations.length > 0 && <Heading>{t('rides:manage.invitations')}</Heading>}
          {invitations.map((booking) => (
            <View key={booking.id} style={styles.person}>
              <Passenger booking={booking} situation="asked" from={offer.origin_area_point} />
              <CancelBooking
                booking={booking}
                now={now}
                refused={reasonFor(booking)}
                onRefused={setRefusal}
              />
              <MoreAboutPassenger booking={booking} name={nameOf(booking.counterpart)} />
              <Rule seed={booking.id} />
            </View>
          ))}
          {canAnswer && (
            <LineAction
              label={t('rides:manage.edit')}
              onPress={() => router.push(toEditOffer(offer.id))}
            />
          )}
          <LineAction
            label={t('rides:repeat.other')}
            onPress={() => router.push(toRepeatOffer(offer.id))}
          />
          {canCancel && (
            <ConfirmAction
              label={t('rides:manage.cancel')}
              consequence={t('rides:manage.cancelText', { count: leaving.length })}
              warning={
                leaving.some((booking) => warnsLate(booking, now)) ? t('rides:confirm.late') : null
              }
              busy={cancel.busy}
              error={cancel.error && t(problemMessageKey(cancel.error, 'driver'))}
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

const NEWS: readonly OfferNews[] = ['sent', 'saved', 'invited'];

/** What just happened, once. */
function News() {
  const { t } = useTranslation('rides');
  const { sent } = useLocalSearchParams<{ sent?: string }>();
  const devotional = useConfigStore(({ config }) => devotionalFor(config, 'confirmation'));
  // The address can come from a link, so it may say anything.
  const news = NEWS.find((one) => one === sent);
  if (!news) return null;
  return (
    <>
      <SentMessage>{t(`manage.${news}`)}</SentMessage>
      {news === 'sent' && devotional && <DevotionalText {...devotional} />}
    </>
  );
}

interface AboutPassenger {
  booking: BookingRead;
  refused: string | null;
  onRefused: (refusal: Refusal | null) => void;
}

/** Runs an action about one passenger, and keeps its refusal where it outlives the row. */
function useRefusal({ booking, onRefused }: Omit<AboutPassenger, 'refused'>) {
  const { t } = useTranslation(['rides', 'errors']);
  const name = usePassengerName()(booking.counterpart);
  const attempt = async (run: () => Promise<unknown>) => {
    onRefused(null);
    const failure = await run();
    if (failure) {
      const reason = t(problemMessageKey(failure, 'driver'));
      const isUnknown = isOutcomeUnknown(failure);
      onRefused({ id: booking.id, status: booking.status, name, reason, isUnknown });
    }
  };
  return { name, attempt };
}

/** Somebody asks for a seat. Accepting shows both of us the phone of the other. */
function Request({ booking, offer, refused, onRefused }: AboutPassenger & { offer: OfferRead }) {
  const { t } = useTranslation('rides');
  const { stacked } = useTextScale();
  const keep = useKeepBooking();
  const { name, attempt } = useRefusal({ booking, onRefused });
  const answered = (decision: 'accepted' | 'declined') => (answer: BookingRead) => {
    keep(answer);
    track('booking_decided', { decision, initiated_by: 'passenger' });
    if (decision === 'accepted') void askForNotificationsAfterRide();
  };
  const accept = useRideAction(
    (_: void, request) => acceptBooking(booking.id, request),
    answered('accepted'),
  );
  const decline = useRideAction(
    (_: void, request) => declineBooking(booking.id, request),
    answered('declined'),
  );
  const spoken = (action: string) => t('manage.actionFor', { action, name });
  return (
    <View style={styles.person}>
      <Passenger booking={booking} situation="invited" from={offer.origin_area_point} />
      <AppText>{t('manage.share')}</AppText>
      {refused !== null && <ErrorText>{refused}</ErrorText>}
      <View style={!stacked && styles.beside}>
        <OnlineSignpost
          label={t('manage.accept')}
          accessibilityLabel={spoken(t('manage.accept'))}
          busy={accept.busy}
          style={!stacked && styles.grow}
          onPress={() => {
            if (!decline.busy) void attempt(accept.run);
          }}
        />
        {!accept.busy && (
          <OnlineLineAction
            label={t('manage.decline')}
            accessibilityLabel={spoken(t('manage.decline'))}
            busy={decline.busy}
            onPress={() => void attempt(decline.run)}
          />
        )}
      </View>
      <MoreAboutPassenger booking={booking} name={name} />
      <Rule seed={booking.id} />
    </View>
  );
}

interface ConfirmedProps extends AboutPassenger {
  /** The contact can be seen. */
  open: boolean;
  /** It can be said that they did not come. */
  missable: boolean;
  now: Date;
}

function Confirmed({ booking, open, missable, now, refused, onRefused }: ConfirmedProps) {
  const { t } = useTranslation('rides');
  const name = usePassengerName()(booking.counterpart);
  return (
    <View style={styles.person}>
      <Passenger booking={booking} situation={open ? 'confirmed' : 'finished'} />
      <PassengerContact bookingId={booking.id} name={name} open={open} />
      {open ? (
        <CancelBooking booking={booking} now={now} refused={refused} onRefused={onRefused} />
      ) : (
        <AppText>{t('booking.until')}</AppText>
      )}
      {missable && <NoShow booking={booking} name={name} />}
      <MoreAboutPassenger booking={booking} name={name} />
      <Rule seed={booking.id} />
    </View>
  );
}

/** Ends one booking of my offer: a confirmed one, or my own invitation. */
function CancelBooking({ booking, now, refused, onRefused }: AboutPassenger & { now: Date }) {
  const { t } = useTranslation('rides');
  const keep = useKeepBooking();
  const { name, attempt } = useRefusal({ booking, onRefused });
  const { run, busy } = useRideAction(
    (_: void, request) => cancelBooking(booking.id, request),
    (answer) => {
      keep(answer);
      track('booking_cancelled', { by: 'driver', late: isLate(booking, new Date()) });
    },
  );
  const isPending = booking.status === 'pending';
  return (
    <ConfirmAction
      label={t(isPending ? 'manage.cancelInvitation' : 'manage.cancelBooking')}
      about={name}
      consequence={t(isPending ? 'manage.cancelInvitationText' : 'booking.cancelText')}
      warning={warnsLate(booking, now) ? t('confirm.late') : null}
      busy={busy}
      error={refused}
      onConfirm={() => void attempt(run)}
    />
  );
}

const styles = StyleSheet.create({
  person: { gap: space.m },
  beside: { flexDirection: 'row', alignItems: 'center', gap: space.xl },
  grow: { flex: 1 },
});
