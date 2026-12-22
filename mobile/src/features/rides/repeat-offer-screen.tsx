import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { repeatOffer } from '@/api/generated/endpoints';
import type { EventRides, OfferRead } from '@/api/generated/model';
import {
  closedState,
  DataMessage,
  NothingYet,
  useEvents,
  useMyRides,
  useNow,
} from '@/features/events';
import { seatsBucket, track } from '@/lib/analytics';
import { formatDate, formatTime, isSameDay } from '@/lib/format';
import { askForNotificationsAfterRide } from '@/lib/notifications';
import type { CachedEvent } from '@/lib/query/persistence';
import {
  AppText,
  Car,
  EmptyState,
  Filter,
  Heading,
  LineAction,
  OnlineSignpost,
  Screen,
  space,
} from '@/ui';

import { fitsEvent, sameDeparture } from './departure';
import { useLeaves, useWhen } from './facts';
import { NoOfferOfMine } from './manage-offer-screen';
import { useOfferError } from './new-offer-screen';
import { useKeepOffer, useLast, useOfferToRepeat, useRideAction } from './queries';
import { departureOf, directionsToDrive } from './ride';
import { toManage, toNewOffer } from './routes';
import { WayBack } from './way-back';

const CAR_LENGTH = 104;

/** S-43 */
export function RepeatOfferScreen() {
  const { t } = useTranslation(['rides', 'events']);
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { mine, waitsFor } = useOfferToRepeat(id);
  // It can leave the lists while the page is open: they are read again after every try.
  const old = useLast(mine);
  const events = useEvents();
  const rides = useMyRides();
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
  const offer = old?.offers.find((one) => one.id === id);
  if (!old || !offer) return <NoOfferOfMine waitsFor={waitsFor} onBack={onBack} />;
  if (events.data && rides.data) {
    return (
      <Repeat
        key={id}
        offer={offer}
        from={old.event}
        events={events.data.items}
        rides={rides.data.items}
        onBack={onBack}
      />
    );
  }
  return (
    <Screen
      title={t('rides:repeat.title')}
      onBack={onBack}
      content={
        // Without my rides the list could have an event that I already have a ride for.
        events.data ? (
          <NothingYet query={rides} what="rides" offlineText={t('events:offline.rides')} />
        ) : (
          <NothingYet query={events} />
        )
      }
    />
  );
}

interface RepeatProps {
  offer: OfferRead;
  from: EventRides['event'];
  events: readonly CachedEvent[];
  rides: readonly EventRides[];
  onBack: () => void;
}

function Repeat({ offer, from, events, rides, onBack }: RepeatProps) {
  const { t } = useTranslation('rides');
  const router = useRouter();
  const now = useNow();
  const loaded = useMyRides();
  const keep = useKeepOffer();
  const when = useWhen(from);
  const [chosen, setChosen] = useState<string | null>(null);
  const [tried, setTried] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const textOf = useOfferError(tried ?? '', 'driver');
  const { run, busy, error } = useRideAction(
    // Only the id: a try after a lost answer must send the same, and events are loaded again.
    (eventId: string, request) => repeatOffer(offer.id, { event_id: eventId }, request),
    (made, eventId) => {
      const { id, direction, seats_total } = made;
      const target = events.find((one) => one.id === eventId);
      if (target) keep(made, target);
      track('offer_created', { direction, seats_bucket: seatsBucket(seats_total) });
      router.replace(toManage(id, 'sent'));
      void askForNotificationsAfterRide();
    },
  );
  const open = events
    .filter((event) => closedState(event, now) === null)
    .sort((one, other) => Date.parse(one.starts_at) - Date.parse(other.starts_at));
  const isFree = ({ id }: CachedEvent) => {
    const mine = rides.find(({ event }) => event.id === id);
    return directionsToDrive(mine).taken[offer.direction] === undefined;
  };
  // What I tried stays: the reason is about it, and after a lost answer the same tap finds the
  // offer that was made.
  const listed = open.filter((event) => event.id === tried || isFree(event));
  const event = listed.find(({ id }) => id === chosen);
  const departure = event && sameDeparture(from, offer, event);
  const isPossible =
    event !== undefined &&
    departure !== undefined &&
    departure > now &&
    fitsEvent(event, { direction: offer.direction, departure_at: departure.toISOString() });
  const send = () => {
    setMissing(event === undefined);
    if (!event) return;
    setTried(event.id);
    void run(event.id);
  };
  return (
    <Screen
      title={t('repeat.title')}
      onBack={onBack}
      figureSize={CAR_LENGTH}
      figure={(size) => (
        <Car
          decorative
          driver={null}
          direction={offer.direction}
          offered={offer.seats_total}
          taken={0}
          length={size}
        />
      )}
      message={<DataMessage events={loaded} />}
      content={
        <>
          <Copied offer={offer} event={event} departure={isPossible ? departure : undefined} />
          {listed.length === 0 ? (
            <EmptyState>{t(open.length === 0 ? 'repeat.noEvents' : 'repeat.allTaken')}</EmptyState>
          ) : (
            <>
              <View style={{ gap: space.m }}>
                <Heading>{t('repeat.question')}</Heading>
                {listed.length < open.length && <AppText>{t('repeat.someTaken')}</AppText>}
                <EventChoice
                  events={listed}
                  value={event?.id ?? null}
                  onChange={(id) => {
                    setChosen(id);
                    setMissing(false);
                  }}
                />
              </View>
              {event && departure && !isPossible ? (
                <View>
                  <AppText variant="strong" accessibilityRole="alert">
                    {t('repeat.badTime', {
                      date: formatDate(departure).toLowerCase(),
                      time: formatTime(departure),
                    })}
                  </AppText>
                  <LineAction
                    label={t('repeat.otherTime')}
                    onPress={() => router.push(toNewOffer(event.id))}
                  />
                </View>
              ) : (
                <OnlineSignpost
                  label={t('repeat.send')}
                  busy={busy}
                  error={
                    missing
                      ? t('repeat.required')
                      : error && event && event.id === tried
                        ? textOf(error, offer.direction)
                        : null
                  }
                  onPress={send}
                />
              )}
            </>
          )}
        </>
      }
    >
      <AppText color="onHeader">{from.title}</AppText>
      <AppText color="onHeader">{when}</AppText>
    </Screen>
  );
}

interface EventChoiceProps {
  events: readonly CachedEvent[];
  value: string | null;
  onChange: (id: string) => void;
}

function EventChoice({ events, value, onChange }: EventChoiceProps) {
  const { t } = useTranslation('rides');
  return (
    <Filter<string>
      vertical
      label={t('repeat.question')}
      value={value}
      onChange={onChange}
      options={events.map(({ id, title, starts_at }) => {
        const start = new Date(starts_at);
        const when = t('when', { date: formatDate(start), time: formatTime(start) });
        return { value: id, label: t('when', { date: title, time: when }) };
      })}
    />
  );
}

interface CopiedProps {
  offer: OfferRead;
  /** The chosen one, and when the copy leaves for it. */
  event: CachedEvent | undefined;
  departure: Date | undefined;
}

/** What the new offer gets from the old one, and what it does not. */
function Copied({ offer, event, departure }: CopiedProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const leaves = useLeaves();
  const { direction, seats_total, vehicle_description, notes, notes_hidden } = offer;
  const isWayBack = direction === 'from_event';
  // Before an event is chosen: the time of the old offer.
  const time = leaves(
    departureOf(departure ? { direction, departure_at: departure.toISOString() } : offer),
  );
  const isOtherDay =
    !isWayBack && event && departure && !isSameDay(departure, new Date(event.starts_at));
  const lines = [
    [t(`ui:direction.${direction}`), time].join(' · '),
    ...(isOtherDay
      ? [t('rides:manage.leavesOn', { date: formatDate(departure).toLowerCase() })]
      : []),
    t('rides:repeat.seats', { count: seats_total }),
    t('rides:repeat.car', { car: vehicle_description }),
    t('rides:repeat.origin'),
    ...(notes !== null && notes !== '' && !notes_hidden
      ? [t('rides:repeat.notes', { notes })]
      : []),
  ];
  return (
    <View style={{ gap: space.xs }}>
      <Heading>{t('rides:repeat.copied')}</Heading>
      {lines.map((line) => (
        <AppText key={line}>{line}</AppText>
      ))}
      <WayBack direction={direction} />
      {!isWayBack && !departure && <AppText>{t('rides:repeat.time')}</AppText>}
      <AppText>
        {t(notes_hidden ? 'rides:repeat.notCopiedHidden' : 'rides:repeat.notCopied')}
      </AppText>
    </View>
  );
}
