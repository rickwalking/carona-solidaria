import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { BookingRead } from '@/api/generated/model';
import { distanceBetween, type Point } from '@/lib/location';
import { AppText, Pair, space, useTextScale, type PairSituation } from '@/ui';

import { useDistance } from './facts';
import { usePassengerName } from './offer-row';
import { peopleOf, peopleSum } from './people';
import { useYou } from './use-you';

const RADIUS = 28;

interface PassengerProps {
  booking: BookingRead;
  situation: PairSituation;
  /** The region of my offer, to say how far away the region of the passenger is. */
  from?: Point;
  children?: ReactNode;
}

/** Who it is, how many people and which way. */
export function Passenger({ booking, situation, from, children }: PassengerProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const { stacked } = useTextScale();
  const you = useYou();
  const distance = useDistance();
  const name = usePassengerName()(booking.counterpart);
  const area = booking.pickup_area_point;
  const facts = [
    t(`ui:direction.${booking.direction}`),
    ...(from && area ? [distance(distanceBetween(from, area) / 1000)] : []),
  ];
  return (
    <View style={stacked ? styles.stacked : styles.row}>
      <Pair
        decorative
        situation={situation}
        you={you}
        other={booking.counterpart.tile}
        name={name}
        radius={RADIUS}
      />
      <View style={!stacked && styles.words}>
        <AppText variant="strong">{name}</AppText>
        <AppText>{peopleSum(t, peopleOf(booking.seats, booking.accompanying_minors))}</AppText>
        <AppText>{facts.join(' · ')}</AppText>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.l },
  stacked: { gap: space.s },
  words: { flex: 1 },
});
