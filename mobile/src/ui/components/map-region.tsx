import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { Circle } from 'react-native-svg';

import { usePressState } from '../hooks/use-press-state';
import { spokenDistance } from '../speech';
import { useTheme } from '../theme/context';
import { layout } from '../theme/theme';
import { CutSurface, Drawing } from './drawing';
import { AppText } from './text';

export const MIN_REGION_SIZE = 52;
export const RING = 2.5;
export const SELECTED_RING = 6;
const FOCUS_GAP = 4;
const CARVED_AT = 6;

interface MapRegionProps {
  /** Null: this is your own region. */
  name: string | null;
  distanceKm?: number;
  /** True size of the region on the ground at this zoom, in dp. */
  size?: number;
  selected?: boolean;
  onPress?: () => void;
}

/**
 * A region of about 500 m, never a point: do not put a dot, pin or figure in the centre.
 * Drawn at its true size, but never smaller than 52 dp.
 */
export function MapRegion({
  name,
  distanceKm = 0,
  size = MIN_REGION_SIZE,
  selected = false,
  onPress,
}: MapRegionProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  const { pressed, focused, handlers } = usePressState();
  const you = name === null;
  const label = name ?? t('map.yourRegion');
  const diameter = Math.max(size, MIN_REGION_SIZE);
  const ring = selected ? SELECTED_RING : RING;
  const box = diameter + 2 * (FOCUS_GAP + layout.lineFocus);
  const centre = { cx: box / 2, cy: box / 2 };
  const spoken = you
    ? label
    : t('map.spokenRegion', { name: label, distance: spokenDistance(t, distanceKm) });
  const content = (
    <>
      <Drawing width={box} height={box}>
        <Circle
          {...centre}
          r={(diameter - ring) / 2}
          fill={you ? colors.you : colors.page}
          fillOpacity={you ? 0.85 : 0.7}
          stroke={colors.text}
          strokeWidth={ring}
        />
        {pressed && (
          <Circle
            {...centre}
            r={diameter / 2 - ring - CARVED_AT}
            fill="none"
            stroke={colors.text}
            strokeWidth={RING}
          />
        )}
        {focused && (
          <Circle
            testID="focus-line"
            {...centre}
            r={diameter / 2 + FOCUS_GAP + layout.lineFocus / 2}
            fill="none"
            stroke={colors.text}
            strokeWidth={layout.lineFocus}
          />
        )}
      </Drawing>
      <NamePlate selected={selected}>{label}</NamePlate>
    </>
  );
  if (!onPress) {
    return (
      <View accessible accessibilityLabel={spoken} style={styles.region}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={styles.region}
    >
      {content}
    </Pressable>
  );
}

/** A name on the map, on a cut plate. */
export function NamePlate({
  children,
  selected = false,
}: {
  children: string;
  selected?: boolean;
}) {
  return (
    <View style={styles.plate}>
      <CutSurface shape="block" seed={children} color={selected ? 'text' : 'page'} />
      <AppText variant="strong" color={selected ? 'page' : 'text'}>
        {children}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  region: { alignItems: 'center', minWidth: layout.touchMin, minHeight: layout.touchMin },
  plate: { paddingHorizontal: 8, paddingVertical: 2 },
});
