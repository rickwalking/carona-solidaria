import { Path } from 'react-native-svg';
import type { StyleProp, ViewStyle } from 'react-native';

import type { Direction } from '../draw/car';
import { DIRECTION_ICONS, ICONS, type IconName, type IconShape } from '../draw/icons';
import { useTextScale, useTheme } from '../theme/context';
import type { ColorToken } from '../theme/theme';
import { Drawing } from './drawing';

interface ShapeProps {
  shape: IconShape;
  /** Height in dp at 100% text. */
  height: number;
  color?: ColorToken;
  style?: StyleProp<ViewStyle>;
}

function CutIcon({ shape, height, color = 'text', style }: ShapeProps) {
  const { colors } = useTheme();
  const { iconScale } = useTextScale();
  const scaled = height * iconScale;
  return (
    <Drawing
      width={(shape.width * scaled) / shape.height}
      height={scaled}
      viewBox={shape.viewBox}
      style={style}
    >
      <Path
        d={shape.d}
        fill={shape.outline ? 'none' : colors[color]}
        {...(shape.outline && { stroke: colors[color], strokeWidth: 1.5 })}
        {...(shape.evenOdd && { fillRule: 'evenodd' as const })}
      />
    </Drawing>
  );
}

interface IconProps extends Omit<ShapeProps, 'shape' | 'height'> {
  name: IconName;
  height?: number;
}

/** Icons grow with the text next to them, up to 1.5 times. */
export function Icon({ name, height, ...props }: IconProps) {
  const shape: IconShape = ICONS[name];
  return <CutIcon shape={shape} height={height ?? shape.height} {...props} />;
}

interface DirectionIconProps extends Omit<ShapeProps, 'shape' | 'height'> {
  direction: Direction;
  height?: number;
}

/** Never alone: the direction is always written next to it. */
export function DirectionIcon({ direction, height = 20, ...props }: DirectionIconProps) {
  return <CutIcon shape={DIRECTION_ICONS[direction]} height={height} {...props} />;
}
