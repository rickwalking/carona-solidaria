import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { Direction } from '@/api/generated/model';
import { AppText, DirectionIcon, Heading, RouteOptions, space } from '@/ui';

import type { DirectionChoice } from './ride';

/** Why a way cannot be taken, by direction. */
export function useTakenReasons({ taken }: DirectionChoice): Partial<Record<Direction, string>> {
  const { t } = useTranslation(['rides', 'ui']);
  return Object.fromEntries(
    Object.entries(taken).map(([direction, { leg, taken: how }]) => [
      direction,
      t(`rides:direction.${how}`, { leg: t(`ui:directionSpoken.${leg}`) }),
    ]),
  );
}

interface DirectionFieldProps {
  choice: DirectionChoice;
  value: Direction | null;
  onChange: (direction: Direction) => void;
  /** Instead of the question of a passenger. */
  label?: string;
}

/** Only the ways that the ride has. With a single one there is nothing to choose. */
export function DirectionField({ choice, value, onChange, label }: DirectionFieldProps) {
  const { t } = useTranslation(['rides', 'ui']);
  const question = label ?? t('rides:direction.question');
  const reasons = useTakenReasons(choice);
  const [only, ...others] = choice.offered;
  return (
    <>
      <Heading>{question}</Heading>
      {only !== undefined && others.length === 0 ? (
        <View style={styles.fixed}>
          <DirectionIcon direction={only} height={36} />
          <AppText variant="strong" style={styles.words}>
            {t('rides:direction.fixed', {
              name: t(`ui:direction.${only}`),
              help: t(`ui:directionHelp.${only}`),
            })}
          </AppText>
        </View>
      ) : (
        <RouteOptions label={question} value={value} onChange={onChange} unavailable={reasons} />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  fixed: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  words: { flex: 1 },
});
