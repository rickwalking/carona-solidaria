import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { speakDate } from '@/lib/format';
import { useOnline } from '@/lib/query/online';
import {
  AppText,
  Car,
  DirectionIcon,
  Icon,
  LineAction,
  Pair,
  Row,
  Rule,
  SignpostLabel,
  space,
  useTextScale,
} from '@/ui';

import type { MyRide } from './my-rides';
import { useDriverName } from './offer-row';
import { endingOf, situationOf } from './progress';
import { isInvitation } from './ride';
import { toBooking, toManage, toRepeatOffer, toRequest } from './routes';
import { useYou } from './use-you';

const RADIUS = 28;
const CAR_LENGTH = 88;
/** The car with its track. The pair is a little narrower, and the words line up. */
const FIGURE_WIDTH = 64;

/** Where a ride is shown whole, and answered. */
export const pageOf = ({ kind, ride }: MyRide) =>
  kind === 'offer'
    ? toManage(ride.id)
    : kind === 'booking'
      ? toBooking(ride.id)
      : toRequest(ride.id);

/** What it is, and how it stands. `past`: it is history. */
function useWords() {
  const { t } = useTranslation('rides');
  const nameOf = useDriverName();
  return ({ kind, ride, toAnswer }: MyRide, past: boolean): { title: string; status: string[] } => {
    if (kind === 'offer') {
      const taken = t('manage.taken', { taken: ride.seats_taken, total: ride.seats_total });
      if (past) {
        const isCancelled = ride.status === 'cancelled';
        return {
          title: t('event.mine.offer'),
          status: [isCancelled ? t('manage.cancelled') : taken],
        };
      }
      const waiting = toAnswer > 0 ? [t('manage.toAnswer', { count: toAnswer })] : [];
      return { title: t('list.offer'), status: [taken, ...waiting] };
    }
    if (kind === 'request') {
      const status = !past
        ? t('request.status.open')
        : ride.status === 'cancelled'
          ? t('request.status.cancelled')
          : t('list.unmatched');
      return { title: t('list.request'), status: [status] };
    }
    const name = nameOf(ride.counterpart);
    if (past) {
      // Not answered before it left: the API writes that down a little later.
      const status = ride.status === 'pending' ? 'expired' : ride.status;
      const ending = endingOf({ ...ride, status });
      return {
        title: t('event.mine.booking', { name }),
        status: [ending === null ? t('booking.finished') : t(`booking.end.${ending}`)],
      };
    }
    if (isInvitation(ride)) {
      return { title: t('event.mine.invitation', { name }), status: [t('event.status.invited')] };
    }
    return ride.status === 'accepted'
      ? { title: t('list.booking', { name }), status: [t('event.status.accepted')] }
      : { title: t('event.mine.booking', { name }), status: [t('event.status.pending')] };
  };
}

interface MyRideRowProps {
  item: MyRide;
  past?: boolean;
  /** Its page has something to show. */
  opens?: boolean;
  line: boolean;
}

export function MyRideRow({ item, past = false, opens = true, line }: MyRideRowProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const router = useRouter();
  const online = useOnline();
  const { stacked } = useTextScale();
  const { title, status } = useWords()(item, past);
  const { direction } = item.ride;
  const isMyTurn = item.toAnswer > 0;
  // Nothing can be answered without a connection, so nothing asks for it.
  const lines =
    isMyTurn && !online && item.kind === 'booking' ? [t('rides:booking.waitingYou')] : status;
  const last = lines.length - 1;
  const canRepeat = past && item.kind === 'offer';
  const row = (
    <Row
      seed={item.ride.id}
      spoken={`${[title, t(`ui:directionSpoken.${direction}`), ...lines].join(', ')}.`}
      onPress={opens ? () => router.push(pageOf(item)) : undefined}
      line={line && !canRepeat}
    >
      <View style={stacked ? styles.stacked : styles.beside}>
        <View style={styles.figure}>
          <Figure item={item} past={past} />
        </View>
        <View style={!stacked && styles.words}>
          <AppText variant="strong">{title}</AppText>
          <View style={styles.route}>
            <DirectionIcon direction={direction} />
            <AppText style={styles.shrink}>{t(`ui:direction.${direction}`)}</AppText>
          </View>
          {lines.map((text, i) =>
            isMyTurn && online && i === last ? (
              <SignpostLabel key={text}>{text}</SignpostLabel>
            ) : (
              <AppText key={text} variant={item.kind === 'offer' && i === 0 ? 'body' : 'strong'}>
                {text}
              </AppText>
            ),
          )}
        </View>
      </View>
      {opens && <Icon name="open" />}
    </Row>
  );
  if (!canRepeat) return row;
  return (
    <View>
      {row}
      <LineAction
        label={t('rides:repeat.this')}
        // The same words stand under every offer of the list.
        accessibilityLabel={t('rides:manage.actionFor', {
          action: t('rides:repeat.this'),
          name: `${item.event.title}, ${speakDate(new Date(item.event.starts_at))}`,
        })}
        onPress={() => router.push(toRepeatOffer(item.ride.id))}
      />
      {line && <Rule seed={item.ride.id} />}
    </View>
  );
}

function Figure({ item, past }: { item: MyRide; past: boolean }) {
  const you = useYou();
  const nameOf = useDriverName();
  if (item.kind === 'offer') {
    const { direction, seats_total, seats_taken } = item.ride;
    return (
      <Car
        decorative
        aligned
        driver={null}
        direction={direction}
        offered={seats_total}
        taken={seats_taken}
        length={CAR_LENGTH}
      />
    );
  }
  if (item.kind === 'request') {
    const situation = !past ? 'asked' : 'cancelled';
    return <Pair decorative situation={situation} you={you} other={null} name="" radius={RADIUS} />;
  }
  const { counterpart, status } = item.ride;
  return (
    <Pair
      decorative
      situation={past && status === 'pending' ? 'cancelled' : situationOf(item.ride, past)}
      you={you}
      other={counterpart.tile}
      name={nameOf(counterpart)}
      radius={RADIUS}
    />
  );
}

const styles = StyleSheet.create({
  beside: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.m },
  stacked: { flex: 1, gap: space.s },
  figure: { minWidth: FIGURE_WIDTH },
  words: { flex: 1 },
  route: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  shrink: { flexShrink: 1 },
});
