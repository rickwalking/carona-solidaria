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
const RING = 2.5;
const SELECTED_RING = 6;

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
  const { focused, handlers } = usePressState();
  const you = name === null;
  const label = name ?? t('map.yourRegion');
  const diameter = Math.max(size, MIN_REGION_SIZE);
  const ring = selected ? SELECTED_RING : RING;
  const box = diameter + SELECTED_RING;
  return (
    <Pressable
      {...handlers}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={
        you
          ? label
          : t('map.spokenRegion', { name: label, distance: spokenDistance(t, distanceKm) })
      }
      accessibilityState={{ selected }}
      disabled={!onPress}
      onPress={onPress}
      style={styles.region}
    >
      <Drawing width={box} height={box}>
        <Circle
          cx={box / 2}
          cy={box / 2}
          r={(diameter - ring) / 2}
          fill={you ? colors.you : colors.page}
          fillOpacity={you ? 0.85 : 0.7}
          stroke={colors.text}
          strokeWidth={focused ? SELECTED_RING : ring}
        />
      </Drawing>
      <NamePlate selected={selected}>{label}</NamePlate>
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
