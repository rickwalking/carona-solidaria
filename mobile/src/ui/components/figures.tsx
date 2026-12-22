import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  useAnimatedValue,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Path } from 'react-native-svg';

import {
  appMarkPaths,
  eventPaths,
  ghostPath,
  halfPaths,
  UNIT,
  type EventFigureKind,
  type HalfDetail,
  type Side,
  type TilePaths,
} from '../draw/tile';
import { useReduceMotion } from '../hooks/use-accessibility';
import { useTheme } from '../theme/context';
import { motion, type ColorToken } from '../theme/theme';
import { Drawing } from './drawing';

const HALF_BOX = `0 0 ${UNIT} ${2 * UNIT}`;
const WHOLE_BOX = `0 0 ${2 * UNIT} ${2 * UNIT}`;
const HALF_GROUND = `M0 0H${UNIT}V${2 * UNIT}H0Z`;
const RIGHT_GROUND = `M${UNIT} 0H${2 * UNIT}V${2 * UNIT}H${UNIT}Z`;
const WHOLE_GROUND = `M0 0H${2 * UNIT}V${2 * UNIT}H0Z`;
const GHOST_LINE = 2;
const MIRRORED = 'scale(-1 1)';

const CORNERS_FROM = 24;
const RIDGES_FROM = 60;

function detailFor(radius: number, ground: boolean): HalfDetail {
  if (!ground || radius < CORNERS_FROM) return 'plain';
  return radius < RIDGES_FROM ? 'corners' : 'full';
}

function Ink({ paths, ground, figure }: { paths: TilePaths; ground: string; figure: string }) {
  return (
    <>
      <Path d={paths.figure} fill={figure} />
      <Path d={paths.gouges} fill={ground} />
    </>
  );
}

interface HalfFigureProps {
  /** 0 to 167; null when it is not known (yet): then only the outline shows. */
  tile: number | null;
  /** You are always on the left, on your colour. The other person is on the right. */
  side: Side;
  /** Half the height. The figure is `radius` wide. */
  radius: number;
  /** Without a ground the figure stands on whatever is behind it. */
  ground?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function HalfFigure({ tile, side, radius, ground = true, style }: HalfFigureProps) {
  const { colors } = useTheme();
  if (tile === null) return <GhostHalf side={side} radius={radius} style={style} />;
  const you = side === 'left';
  const groundColor = you ? colors.you : colors.other;
  return (
    <Drawing width={radius} height={2 * radius} viewBox={HALF_BOX} style={style}>
      {ground && <Path d={HALF_GROUND} fill={groundColor} />}
      <Ink
        paths={halfPaths(tile, side, detailFor(radius, ground))}
        ground={groundColor}
        figure={you ? colors.onYou : colors.onOther}
      />
    </Drawing>
  );
}

interface GhostProps {
  side: Side;
  radius: number;
  style?: StyleProp<ViewStyle>;
}

/** Somebody who is not there yet. */
function GhostHalf({ side, radius, style }: GhostProps) {
  const { colors } = useTheme();
  // Room for the line itself, which runs along the joint.
  const line = (GHOST_LINE / radius) * UNIT;
  const x = side === 'left' ? -UNIT : -line / 2;
  return (
    <Drawing
      width={radius + GHOST_LINE / 2}
      height={2 * radius}
      viewBox={`${x} ${-UNIT} ${UNIT + line / 2} ${2 * UNIT}`}
      style={style}
    >
      <Path
        d={ghostPath(2)}
        {...(side === 'left' && { transform: MIRRORED })}
        fill="none"
        stroke={colors.text}
        strokeWidth={line}
        strokeLinejoin="round"
      />
    </Drawing>
  );
}

function GhostWhole({ radius }: { radius: number }) {
  const { colors } = useTheme();
  return (
    <Drawing
      width={2 * radius}
      height={2 * radius}
      viewBox={`${-UNIT} ${-UNIT} ${2 * UNIT} ${2 * UNIT}`}
    >
      <Path
        d={ghostPath(4)}
        fill="none"
        stroke={colors.text}
        strokeWidth={(GHOST_LINE / radius) * UNIT}
        strokeLinejoin="round"
      />
    </Drawing>
  );
}

export type PairSituation =
  'asked' | 'invited' | 'about_to_confirm' | 'confirmed' | 'finished' | 'cancelled';

interface PairProps {
  situation: PairSituation;
  /** Your tile number, and theirs from the API. */
  you: number | null;
  other: number | null;
  /** Of the other person; read out by a screen reader. */
  name: string;
  radius: number;
  /** The words next to the pair already say everything. */
  decorative?: boolean;
  style?: StyleProp<ViewStyle>;
}

const GAP = 8;

/** Two people and how settled their ride is. The words always come with it. */
export function Pair({
  situation,
  you,
  other,
  name,
  radius,
  decorative = false,
  style,
}: PairProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  const confirmed = situation === 'confirmed';
  const { offset, opacity } = useJoining(confirmed, t('pair.confirmed'));
  const slideLeft = { opacity, transform: [{ translateX: Animated.multiply(offset, -1) }] };
  const slideRight = { opacity, transform: [{ translateX: offset }] };

  const label = decorative
    ? {
        accessibilityElementsHidden: true,
        importantForAccessibility: 'no-hide-descendants' as const,
      }
    : {
        accessible: true,
        accessibilityRole: 'image' as const,
        accessibilityLabel: t(`pair.spoken.${situation}`, { name }),
      };

  if (situation === 'finished') {
    return (
      <View {...label} style={style}>
        <GhostWhole radius={radius} />
      </View>
    );
  }
  if (situation === 'cancelled') {
    return (
      <View {...label} style={[styles.pair, styles.apart, style]}>
        <HalfFigure tile={other} side="right" radius={radius} ground={false} />
        <HalfFigure tile={you} side="left" radius={radius} />
      </View>
    );
  }
  return (
    <View {...label} style={[styles.pair, !confirmed && styles.apart, style]}>
      <Animated.View style={slideLeft}>
        <HalfFigure tile={situation === 'invited' ? null : you} side="left" radius={radius} />
      </Animated.View>
      <Animated.View style={slideRight}>
        <HalfFigure
          tile={situation === 'asked' ? null : other}
          side="right"
          radius={radius}
          ground={situation !== 'invited'}
        />
      </Animated.View>
      {confirmed && (
        <View
          style={[
            styles.seam,
            {
              backgroundColor: colors.seam,
              width: Math.max(1.5, radius * 0.028),
              left: radius - Math.max(0.75, radius * 0.014),
            },
          ]}
        />
      )}
    </View>
  );
}

/** The halves slide together once, when a ride turns confirmed while it is on screen. */
function useJoining(confirmed: boolean, announcement: string) {
  const reduceMotion = useReduceMotion();
  const offset = useAnimatedValue(0);
  const opacity = useAnimatedValue(1);
  const before = useRef(confirmed);

  useEffect(() => {
    const changed = confirmed && !before.current;
    before.current = confirmed;
    if (!changed) return;
    AccessibilityInfo.announceForAccessibility(announcement);
    const value = reduceMotion ? opacity : offset;
    value.setValue(reduceMotion ? 0 : GAP / 2);
    Animated.timing(value, {
      toValue: reduceMotion ? 1 : 0,
      duration: reduceMotion ? motion.press : motion.join,
      easing: Easing.bezier(...motion.easing),
      useNativeDriver: true,
    }).start();
  }, [confirmed, announcement, reduceMotion, offset, opacity]);

  return { offset, opacity };
}

interface EventFigureProps {
  kind: EventFigureKind;
  size: number;
  /** Where it stands: on the page, in the header, on your colour, or inverted on the map. */
  on?: 'page' | 'header' | 'you' | 'map';
  style?: StyleProp<ViewStyle>;
}

const EVENT_COLORS = {
  page: ['page', 'text'],
  header: ['header', 'onHeader'],
  you: ['you', 'onYou'],
  map: ['text', 'page'],
} as const satisfies Record<string, readonly [ColorToken, ColorToken]>;

export function EventFigure({ kind, size, on = 'page', style }: EventFigureProps) {
  const { colors } = useTheme();
  const [ground, figure] = EVENT_COLORS[on];
  const corners = on !== 'page' && size / 2 >= CORNERS_FROM;
  return (
    <Drawing width={size} height={size} viewBox={WHOLE_BOX} style={style}>
      {on !== 'page' && <Path d={WHOLE_GROUND} fill={colors[ground]} />}
      <Ink paths={eventPaths(kind, corners)} ground={colors[ground]} figure={colors[figure]} />
    </Drawing>
  );
}

/** The app's own figure: half on your colour, half on the page. */
export function AppMark({ size, style }: { size: number; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  const { left, right } = appMarkPaths();
  return (
    <Drawing width={size} height={size} viewBox={WHOLE_BOX} style={style}>
      <Path d={HALF_GROUND} fill={colors.you} />
      <Ink paths={left} ground={colors.you} figure={colors.onYou} />
      <Path d={RIGHT_GROUND} fill={colors.other} />
      <Ink paths={right} ground={colors.other} figure={colors.onOther} />
      <Path d={`M${UNIT - 1.4} 0h2.8v${2 * UNIT}h-2.8Z`} fill={colors.seam} />
    </Drawing>
  );
}

const styles = StyleSheet.create({
  pair: { flexDirection: 'row', alignSelf: 'flex-start' },
  apart: { gap: GAP },
  seam: { position: 'absolute', top: 0, bottom: 0 },
});
