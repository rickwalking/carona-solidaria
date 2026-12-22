import { useIsFocused, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { useNow } from '@/features/events';
import { AppText, Car, layout, Pair, Signpost, space, useTextScale } from '@/ui';

import { ReachDriver } from './contact';
import { useWhen } from './facts';
import { pageOf } from './my-ride-row';
import { nextRide, openContacts, type MyRide } from './my-rides';
import { useDriverName } from './offer-row';
import { situationOf } from './progress';
import { useForgetClosed } from './queries';
import { hasContact, isInvitation } from './ride';
import { useAllRides } from './use-all-rides';
import { useYou } from './use-you';

const PAIR_SIZE = 144;
const CAR_LENGTH = 120;

/** "Sua próxima carona", for the header of S-30. Null: there is none. */
export function useNextRide() {
  const now = useNow();
  const { rides, coming, past } = useAllRides(now);
  // All of them, not only the next one: another ride can become the next while this one is on.
  useForgetClosed(openContacts(rides ?? [], now), !coming.isFetching && !past.isFetching);
  const next = nextRide(rides ?? [], now);
  if (next === null) return null;
  return {
    figureSize: next.kind === 'offer' ? CAR_LENGTH : PAIR_SIZE,
    figure: (size: number) => <Figure next={next} size={size} />,
    children: <Words next={next} />,
    below: <Details key={next.ride.id} next={next} now={now} />,
  };
}

function Figure({ next, size }: { next: MyRide; size: number }) {
  const you = useYou();
  const nameOf = useDriverName();
  if (next.kind === 'offer') {
    const { direction, seats_total, seats_taken } = next.ride;
    return (
      <Car
        decorative
        driver={null}
        direction={direction}
        offered={seats_total}
        taken={seats_taken}
        length={size}
      />
    );
  }
  const other = next.kind === 'booking' ? next.ride.counterpart : null;
  return (
    <Pair
      decorative
      situation={next.kind === 'booking' ? situationOf(next.ride, false) : 'asked'}
      you={you}
      other={other?.tile ?? null}
      name={other ? nameOf(other) : ''}
      radius={size / 2}
      // To the edge of the screen.
      style={styles.pair}
    />
  );
}

function Words({ next }: { next: MyRide }) {
  const { t } = useTranslation('rides');
  const nameOf = useDriverName();
  const { kind, ride, toAnswer } = next;
  return (
    <View style={styles.words}>
      <AppText color="onHeader">{t('next.title')}</AppText>
      {kind === 'offer' && (
        <>
          <AppText variant="head" color="onHeader">
            {t('next.offer', { count: ride.seats_total })}
          </AppText>
          <AppText variant="strong" color="onHeader">
            {toAnswer > 0
              ? t('manage.toAnswer', { count: toAnswer })
              : t('manage.taken', { taken: ride.seats_taken, total: ride.seats_total })}
          </AppText>
        </>
      )}
      {kind === 'request' && (
        <>
          <AppText variant="head" color="onHeader">
            {t('next.request')}
          </AppText>
          <AppText variant="strong" color="onHeader">
            {t('event.status.open')}
          </AppText>
        </>
      )}
      {kind === 'booking' &&
        (ride.status === 'accepted' ? (
          <>
            <AppText variant="head" color="onHeader">
              {t('event.status.accepted')}
            </AppText>
            <AppText color="onHeader">{t('next.with')}</AppText>
            <AppText variant="head" color="onHeader">
              {nameOf(ride.counterpart)}
            </AppText>
          </>
        ) : isInvitation(ride) ? (
          <>
            <AppText variant="head" color="onHeader">
              {t('event.mine.invitation', { name: nameOf(ride.counterpart) })}
            </AppText>
            <AppText variant="strong" color="onHeader">
              {t('booking.waitingYou')}
            </AppText>
          </>
        ) : (
          <AppText variant="head" color="onHeader">
            {t('event.status.pending')}
          </AppText>
        ))}
    </View>
  );
}

/** Which event, and the way to the ride and to its driver. */
function Details({ next, now }: { next: MyRide; now: Date }) {
  const { t } = useTranslation('rides');
  const router = useRouter();
  const { stacked } = useTextScale();
  const when = useWhen(next.event);
  // This screen stays open behind the others. A contact that nobody looks at has to go.
  const isSeen = useIsFocused();
  return (
    <View style={styles.details}>
      <View>
        <AppText variant="title" color="onHeader">
          {next.event.title}
        </AppText>
        <AppText color="onHeader">{when}</AppText>
      </View>
      <View style={stacked ? styles.column : styles.actions}>
        <Signpost hug label={t('next.details')} onPress={() => router.push(pageOf(next))} />
        {isSeen && next.kind === 'booking' && next.ride.status === 'accepted' && (
          <ReachDriver bookingId={next.ride.id} open={hasContact(next.ride, next.event, now)} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pair: { marginRight: -layout.screenMargin },
  words: { paddingTop: space.m },
  details: { paddingTop: space.m, gap: space.m },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.l },
  column: { gap: space.m },
});
