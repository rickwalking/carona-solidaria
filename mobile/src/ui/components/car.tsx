import { useTranslation } from 'react-i18next';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Path } from 'react-native-svg';

import {
  CAR_BOX,
  CAR_BOX_WITH_TRACK,
  carParts,
  MAX_DRAWN_SEATS,
  type CarPaint,
  type Direction,
} from '../draw/car';
import { speakCar } from '../speech';
import { useTheme } from '../theme/context';
import type { ColorToken } from '../theme/theme';
import { Drawing } from './drawing';

const PAINTS = {
  ink: 'text',
  paper: 'page',
  you: 'you',
  onYou: 'onYou',
} as const satisfies Record<CarPaint, ColorToken>;
/** Lines carved into the car end round; the track outside it is cut straight. */
const LINE_ENDS = { ink: 'butt', paper: 'round', you: 'butt', onYou: 'butt' } as const;
const PAINTS_ON_YOU = { ...PAINTS, ink: 'onYou', paper: 'you' } as const;

export interface CarProps {
  direction: Direction;
  /** Seats offered and taken. Above four the drawing keeps to four; the text has the number. */
  offered: number;
  taken?: number;
  /** Null: you drive this car. */
  driver: string | null;
  /** How many of the taken seats are yours, as a rider. */
  yours?: number;
  /** Length of the car itself, without the track of the return trip. */
  length: number;
  /** Keeps room for the track, so cars line up in a list. */
  aligned?: boolean;
  /** In a row that already says everything. */
  decorative?: boolean;
  /** Standing on your colour, which stays light in dark mode: the selected tab. */
  onYou?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * A car seen from above: which way it travels and which seats are free. Always the same car.
 * It says how many seats, not who sits where, and never the real model or colour.
 */
export function Car({
  direction,
  offered,
  taken = 0,
  driver,
  yours = 0,
  length,
  aligned = false,
  decorative = false,
  onYou = false,
  style,
}: CarProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  const drawn = Math.min(offered, MAX_DRAWN_SEATS);
  // With more seats than the drawing has, the free ones are the ones that matter.
  const drawnTaken = Math.max(0, drawn - Math.min(drawn, offered - taken));
  const box = aligned || direction === 'round_trip' ? CAR_BOX_WITH_TRACK : CAR_BOX;
  const scale = length / CAR_BOX.height;
  const parts = carParts({
    offered: drawn,
    taken: Math.max(drawnTaken, Math.min(yours, drawn)),
    you: driver === null ? 'driver' : yours > 0 ? 'rider' : null,
    yours,
    direction,
  });
  const paints = onYou ? PAINTS_ON_YOU : PAINTS;
  const image = (
    <Drawing
      width={box.width * scale}
      height={box.height * scale}
      viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
    >
      {parts.map(({ d, fill, stroke, strokeWidth }) => (
        <Path
          key={d}
          d={d}
          fill={fill ? colors[paints[fill]] : 'none'}
          {...(stroke && {
            stroke: colors[paints[stroke]],
            strokeWidth,
            strokeLinecap: LINE_ENDS[stroke],
          })}
        />
      ))}
    </Drawing>
  );
  if (decorative) return <View style={style}>{image}</View>;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={speakCar(t, { driver, direction, offered, taken, yours })}
      style={style}
    >
      {image}
    </View>
  );
}
