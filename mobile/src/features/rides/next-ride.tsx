import { useIsFocused, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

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
  const { t } = useTranslation('rides');
  const { width } = useWindowDimensions();
  const { scale } = useTextScale();
  const now = useNow();
  const { rides, coming, past } = useAllRides(now);
  // All of them, not only the next one: another ride can become the next while this one is on.
  useForgetClosed(openContacts(rides ?? [], now), !coming.isFetching && !past.isFetching);
  const linesOf = useLines();
  const next = nextRide(rides ?? [], now);
  if (next === null) return null;
  const lines = linesOf(next);
  const heads = lines.filter(({ variant }) => variant === 'head').map(({ text }) => text);
  const room = figureRoom(heads, width, scale);
  return {
    figureSize: Math.min(room, next.kind === 'offer' ? CAR_LENGTH : PAIR_SIZE),
    figure: (size: number) => size > 0 && <Figure next={next} size={size} />,
    children: (
      <View style={styles.words}>
        <AppText color="onHeader">{t('next.title')}</AppText>
        {lines.map(({ text, variant }) => (
          <AppText key={text} variant={variant} color="onHeader">
            {text}
          </AppText>
        ))}
      </View>
    ),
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

interface Line {
  text: string;
  variant: 'body' | 'strong' | 'head';
}

/** How it stands, one fact a line. */
function useLines() {
  const { t } = useTranslation('rides');
  const nameOf = useDriverName();
  return ({ kind, ride, toAnswer }: MyRide): Line[] => {
    if (kind === 'offer') {
      const status =
        toAnswer > 0
          ? t('manage.toAnswer', { count: toAnswer })
          : t('manage.taken', { taken: ride.seats_taken, total: ride.seats_total });
      return [
        { text: t('next.offer', { count: ride.seats_total }), variant: 'head' },
        { text: status, variant: 'strong' },
      ];
    }
    if (kind === 'request') {
      return [
        { text: t('next.request'), variant: 'head' },
        { text: t('event.status.open'), variant: 'strong' },
      ];
    }
    const name = nameOf(ride.counterpart);
    if (ride.status === 'accepted') {
      return [
        { text: t('event.status.accepted'), variant: 'head' },
        { text: t('next.with'), variant: 'body' },
        { text: name, variant: 'head' },
      ];
    }
    if (isInvitation(ride)) {
      return [
        { text: t('event.mine.invitation', { name }), variant: 'head' },
        { text: t('booking.waitingYou'), variant: 'strong' },
      ];
    }
    return [{ text: t('event.status.pending'), variant: 'head' }];
  };
}

/** Average advance of the heading font per letter, a little on the safe side. */
const LETTER_WIDTH = 14;
const LEAST_FIGURE = 60;

/** What is left for the figure next to the longest word, so that none is broken. 0: no figure. */
export function figureRoom(texts: readonly string[], width: number, scale: number): number {
  const longest = Math.max(...texts.flatMap((text) => text.split(' ')).map((w) => w.length));
  const room = width - 2 * layout.screenMargin - space.m - longest * LETTER_WIDTH * scale;
  return room < LEAST_FIGURE ? 0 : room;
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
