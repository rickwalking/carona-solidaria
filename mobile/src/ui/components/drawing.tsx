import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import {
  blockPath,
  edgePaths,
  EDGE_HEIGHT,
  looseTipPath,
  rulePath,
  slabPath,
} from '../draw/surface';
import { useSize } from '../hooks/use-size';
import { useTheme } from '../theme/context';
import { layout, type ColorToken } from '../theme/theme';

interface DrawingProps {
  width: number;
  height: number;
  viewBox?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

/** Every drawing is silent: the words next to it, or its parent, say what it means. */
export function Drawing({ width, height, viewBox, children, style }: DrawingProps) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={style}
    >
      <Svg width={width} height={height} viewBox={viewBox ?? `0 0 ${width} ${height}`}>
        {children}
      </Svg>
    </View>
  );
}

interface RuleProps {
  seed: string;
  /** 2.5 between rows, 5 under a field or an action, 7 when that one is pressed or focused. */
  thickness?: number;
  color?: ColorToken;
  style?: StyleProp<ViewStyle>;
}

/** A cut line across the width it is given. */
export function Rule({ seed, thickness = layout.lineThin, color = 'text', style }: RuleProps) {
  const { colors } = useTheme();
  const [size, onLayout] = useSize();
  return (
    <View onLayout={onLayout} style={[{ height: thickness }, style]}>
      {size !== null && (
        <Drawing width={size.width} height={thickness}>
          <Path d={rulePath(size.width, thickness, seed)} fill={colors[color]} />
        </Drawing>
      )}
    </View>
  );
}

interface CutSurfaceProps {
  shape: 'slab' | 'block';
  seed: string;
  color: ColorToken;
  /** Colour of what is carved into the surface. */
  carve?: ColorToken;
  /** No ink, only the outline: not available. */
  outlined?: boolean;
  pressed?: boolean;
  focused?: boolean;
  /** The tip comes loose while something is being sent. */
  loose?: boolean;
  /** Mirrors a slab, for the left arm of the crossroads. */
  pointsLeft?: boolean;
  tip?: number;
}

const PRESS_INSET = 6;
const PRESSED_AT = `translate(${PRESS_INSET} ${PRESS_INSET})`;
const FOCUS_OUTSET = 4 + layout.lineFocus;

/** Fills its parent with a cut shape. Put it first, so the content lies on top. */
export function CutSurface({
  shape,
  seed,
  color,
  carve = 'page',
  outlined = false,
  pressed = false,
  focused = false,
  loose = false,
  pointsLeft = false,
  tip,
}: CutSurfaceProps) {
  const { colors } = useTheme();
  const [size, onLayout] = useSize();
  const path = (width: number, height: number) =>
    shape === 'slab' ? slabPath(width, height, seed, tip) : blockPath(width, height, seed);

  return (
    <View
      onLayout={onLayout}
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        pointsLeft && styles.mirrored,
        // Until the size is known: the text on top must be readable from the first frame.
        size === null && !outlined && { backgroundColor: colors[color] },
      ]}
    >
      {size !== null && (
        <Drawing width={size.width} height={size.height}>
          <Path
            d={path(size.width, size.height)}
            fill={outlined ? 'none' : colors[color]}
            {...(outlined && { stroke: colors.text, strokeWidth: 1.5 })}
          />
          {pressed && !outlined && (
            <Path
              d={path(size.width - 2 * PRESS_INSET, size.height - 2 * PRESS_INSET)}
              transform={PRESSED_AT}
              fill="none"
              stroke={colors[carve]}
              strokeWidth={layout.lineThin}
            />
          )}
          {loose && <Path d={looseTipPath(size.width, size.height)} fill={colors[carve]} />}
        </Drawing>
      )}
      {size !== null && focused && (
        <Drawing
          width={size.width + 2 * FOCUS_OUTSET}
          height={size.height + 2 * FOCUS_OUTSET}
          style={styles.focus}
        >
          <Path
            testID="focus-line"
            d={path(size.width + 2 * FOCUS_OUTSET, size.height + 2 * FOCUS_OUTSET)}
            fill="none"
            stroke={colors.text}
            strokeWidth={layout.lineFocus}
          />
        </Drawing>
      )}
    </View>
  );
}

interface EdgeProps {
  seed: string;
  color?: ColorToken;
}

/** Closes the header field: an uneven edge, and in dark mode a carved line. */
export function HeaderEdge({ seed, color = 'header' }: EdgeProps) {
  const { colors, scheme } = useTheme();
  const [size, onLayout] = useSize();
  const edge = size && edgePaths(size.width, seed);
  return (
    <View onLayout={onLayout} pointerEvents="none" style={styles.edge}>
      {size !== null && edge !== null && (
        <Drawing width={size.width} height={EDGE_HEIGHT}>
          <Path d={edge.fill} fill={colors[color]} />
          {scheme === 'dark' && (
            <Path d={edge.line} fill="none" stroke={colors.text} strokeWidth={layout.lineThin} />
          )}
        </Drawing>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  mirrored: { transform: [{ scaleX: -1 }] },
  focus: { position: 'absolute', left: -FOCUS_OUTSET, top: -FOCUS_OUTSET },
  edge: { position: 'absolute', left: 0, right: 0, bottom: 2 - EDGE_HEIGHT, height: EDGE_HEIGHT },
});
