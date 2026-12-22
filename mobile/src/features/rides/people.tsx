import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { Direction } from '@/api/generated/model';
import { AppText, Car, Counter, ErrorText, Heading, space, useTextScale } from '@/ui';

import { MAX_PEOPLE } from './ride';

export interface People {
  adults: number;
  children: number;
}

export const totalOf = ({ adults, children }: People): number => adults + children;

/** The API counts everybody as `seats`, and how many of them are children. */
export const peopleOf = (seats: number, children: number): People => ({
  adults: seats - children,
  children,
});

/** "1 adulto e 2 crianças" */
export function peopleText(
  t: TFunction<'rides'>,
  { adults, children }: People,
  joined: 'both' | 'plus' = 'both',
): string {
  const grownUps = t('people.adults', { count: adults });
  if (children === 0) return grownUps;
  return t(`people.${joined}`, {
    adults: grownUps,
    children: t('people.children', { count: children }),
  });
}

/** "1 adulto + 2 crianças", where a driver decides about them. */
export const peopleSum = (t: TFunction<'rides'>, people: People): string =>
  peopleText(t, people, 'plus');

interface PeopleFieldsProps {
  value: People;
  onChange: (value: People) => void;
  /** Free seats of the offer. Without an offer only the limit of the API counts. */
  car?: { free: number; driver: string; direction: Direction };
}

const CAR_LENGTH = 190;

/** How many travel, with the car filling up when there is one. */
export function PeopleFields({ value, onChange, car }: PeopleFieldsProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const { stacked } = useTextScale();
  const { adults, children } = value;
  const total = totalOf(value);
  const most = Math.min(MAX_PEOPLE, car?.free ?? MAX_PEOPLE);
  const limit =
    car === undefined || car.free > MAX_PEOPLE
      ? t('rides:people.maximum', { count: MAX_PEOPLE })
      : t('rides:people.full', { count: most });
  const announce = (count: number) =>
    car === undefined
      ? peopleText(t, value)
      : t('ui:free', { count: Math.max(0, car.free - count) });
  return (
    <>
      <Heading>{t('rides:people.question')}</Heading>
      <View style={!stacked && styles.beside}>
        {car && (
          <Car
            driver={car.driver}
            direction={car.direction}
            offered={Math.max(car.free, total)}
            taken={total}
            yours={total}
            length={CAR_LENGTH}
          />
        )}
        <View style={styles.counters}>
          <Counter
            label={t('rides:people.adultsLabel')}
            help={t('rides:people.adultsHelp')}
            value={adults}
            min={1}
            max={Math.max(1, most - children)}
            announce={(next) => announce(next + children)}
            onChange={(next) => onChange({ adults: next, children })}
          />
          <Counter
            label={t('rides:people.childrenLabel')}
            value={children}
            min={0}
            max={Math.max(0, most - adults)}
            announce={(next) => announce(adults + next)}
            onChange={(next) => onChange({ adults, children: next })}
          />
        </View>
      </View>
      {total > most ? (
        <ErrorText>{limit}</ErrorText>
      ) : (
        total === most && <AppText variant="strong">{limit}</AppText>
      )}
      <AppText>{t('rides:people.note', { people: peopleText(t, value) })}</AppText>
    </>
  );
}

const styles = StyleSheet.create({
  beside: { flexDirection: 'row', alignItems: 'center', gap: space.xl },
  counters: { flex: 1, gap: space.l },
});
