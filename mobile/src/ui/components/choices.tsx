import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import type { Direction } from '../draw/car';
import { usePressState } from '../hooks/use-press-state';
import { useTextScale } from '../theme/context';
import { layout, space } from '../theme/theme';
import { CutSurface, Rule } from './drawing';
import { FocusFrame } from './focus-frame';
import { DirectionIcon, Icon } from './icon';
import { ErrorText } from './signpost';
import { AppText } from './text';

const PRESSED_LINE = 5;

interface OptionProps {
  label: string;
  position: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  /** Around the content, inside the shape. */
  contentStyle: StyleProp<ViewStyle>;
  style?: StyleProp<ViewStyle>;
  seed: string;
  children: ReactNode;
}

/** One radio option. Chosen is blue plus a check mark plus a black line, never blue alone. */
function Option({
  label,
  position,
  selected,
  disabled = false,
  onPress,
  contentStyle,
  style,
  seed,
  children,
}: OptionProps) {
  const { pressed, focused, handlers } = usePressState();
  return (
    <Pressable
      {...handlers}
      accessibilityRole="radio"
      accessibilityLabel={`${label}, ${position}`}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={style}
    >
      {selected && <CutSurface shape="block" seed={seed} color="you" />}
      {focused && <FocusFrame />}
      <View style={contentStyle}>{children}</View>
      {(selected || pressed) && (
        <Rule seed={seed} thickness={PRESSED_LINE} style={styles.optionLine} />
      )}
    </Pressable>
  );
}

export interface FilterOption<T extends string> {
  value: T;
  label: string;
  direction?: Direction;
}

interface FilterProps<T extends string> {
  /** What is being chosen, for a screen reader. */
  label: string;
  options: readonly FilterOption<T>[];
  /** Null: nothing is chosen yet. */
  value: T | null;
  onChange: (value: T) => void;
  /** One below the other, for long labels. */
  vertical?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** Filters a list, or switches its period. Remove an option that does not apply. */
export function Filter<T extends string>({
  label,
  options,
  value,
  onChange,
  vertical = false,
  style,
}: FilterProps<T>) {
  const { t } = useTranslation('ui');
  const { stacked } = useTextScale();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[stacked || vertical ? styles.column : styles.filters, style]}
    >
      {options.map((option, i) => {
        const selected = option.value === value;
        return (
          <Option
            key={option.value}
            label={option.label}
            position={t('position', { index: i + 1, total: options.length })}
            selected={selected}
            onPress={() => onChange(option.value)}
            seed={option.value}
            contentStyle={styles.filter}
          >
            {selected ? (
              <Icon name="check" color="onYou" />
            ) : (
              option.direction && <DirectionIcon direction={option.direction} height={24} />
            )}
            <AppText variant="strong" color={selected ? 'onYou' : 'text'} style={styles.shrink}>
              {option.label}
            </AppText>
          </Option>
        );
      })}
    </View>
  );
}

const ALL_DIRECTIONS: readonly Direction[] = ['to_event', 'from_event', 'round_trip'];

interface RouteOptionsProps {
  label: string;
  value: Direction | null;
  onChange: (value: Direction) => void;
  /** Why an option cannot be chosen: "Marcos só oferece ida". */
  unavailable?: Partial<Record<Direction, string>>;
  error?: string | null | undefined;
  style?: StyleProp<ViewStyle>;
}

/** Ida, volta, or both. The event is up. */
export function RouteOptions({
  label,
  value,
  onChange,
  unavailable = {},
  error,
  style,
}: RouteOptionsProps) {
  const { t } = useTranslation('ui');
  const { stacked } = useTextScale();
  return (
    <View style={style}>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={stacked ? styles.column : styles.routes}
      >
        {ALL_DIRECTIONS.map((direction, i) => {
          const selected = direction === value;
          const reason = unavailable[direction];
          const name = t(`direction.${direction}`);
          const help = reason ?? t(`directionHelp.${direction}`);
          return (
            <Option
              key={direction}
              label={`${name}, ${help}`}
              position={t('position', { index: i + 1, total: ALL_DIRECTIONS.length })}
              selected={selected}
              disabled={reason !== undefined}
              onPress={() => onChange(direction)}
              seed={direction}
              style={!stacked && styles.route}
              contentStyle={styles.routeContent}
            >
              <View style={styles.routeTop}>
                {/* No ink when it cannot be chosen: only the words stay. */}
                {reason === undefined && (
                  <DirectionIcon
                    direction={direction}
                    height={36}
                    color={selected ? 'onYou' : 'text'}
                  />
                )}
                {selected && <Icon name="check" color="onYou" />}
              </View>
              <AppText variant="strong" color={selected ? 'onYou' : 'text'}>
                {name}
              </AppText>
              <AppText color={selected ? 'onYou' : 'text'}>{help}</AppText>
            </Option>
          );
        })}
      </View>
      {error != null && <ErrorText style={styles.error}>{error}</ErrorText>}
    </View>
  );
}

const styles = StyleSheet.create({
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  column: { gap: space.s },
  filter: {
    minHeight: layout.touchMin,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    paddingHorizontal: space.m,
  },
  routes: { flexDirection: 'row', gap: space.s },
  route: { flex: 1 },
  routeContent: { padding: space.s, minHeight: layout.touchMin },
  routeTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    minHeight: 40,
  },
  optionLine: { position: 'absolute', left: 0, right: 0, bottom: -2 },
  shrink: { flexShrink: 1 },
  error: { marginTop: space.m },
});
