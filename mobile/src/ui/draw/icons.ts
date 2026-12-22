import type { Direction } from './car';
import { gouge, mergedPath, polygonPath, seeded, type Point, type Polygon } from './knife';

/** The icons of the app, cut with the same knife (DESIGN.md section 12, rule 5). */
export interface IconShape {
  viewBox: string;
  width: number;
  height: number;
  d: string;
  /** Drawn as an outline instead of ink: something that is not available. */
  outline?: boolean;
  evenOdd?: boolean;
}

const icon = (width: number, height: number, d: string): IconShape => ({
  viewBox: `0 0 ${width} ${height}`,
  width,
  height,
  d,
});

const ARROW: Polygon = [
  [9.2, 39],
  [9.6, 27],
  [8.8, 15.5],
  [1, 17.2],
  [7.5, 8],
  [14.2, 0.6],
  [20.5, 8.2],
  [27, 16.8],
  [19, 15.6],
  [18.5, 27],
  [19.3, 39.4],
];

const U_TURN: Polygon = [
  [27.2, 39.5],
  [27.5, 24],
  [26.8, 12.5],
  [23, 4.8],
  [15.5, 1.4],
  [7.8, 4.6],
  [4.3, 12.3],
  [4.1, 22.5],
  [-1.5, 21.6],
  [3.8, 31.5],
  [8.3, 38.5],
  [13.5, 31],
  [18.6, 21.3],
  [12.6, 22.6],
  [12.7, 13.2],
  [15.7, 9.6],
  [18.9, 13],
  [18.8, 25],
  [18.4, 39.2],
];

const arrow = (points: Polygon): IconShape => ({
  viewBox: '-1.5 0 30 40',
  width: 30,
  height: 40,
  d: polygonPath(points),
});

/** The event is up: up is "ida", down is "volta". */
export const DIRECTION_ICONS: Record<Direction, IconShape> = {
  to_event: arrow(ARROW),
  from_event: arrow(ARROW.map(([x, y]): Point => [27 - x, 40 - y])),
  round_trip: arrow(U_TURN),
};

export const ICONS = {
  back: icon(18, 20, 'M12.5 1L16 3.8L8 10.2L16.3 16.5L12.8 19.3L1.2 10.3Z'),
  minus: icon(22, 22, 'M2 9L20 8.4L20.4 13L1.7 13.4Z'),
  minusOff: { ...icon(24, 22, 'M2 8.2L21.6 7.6L22 13.6L1.7 14Z'), outline: true },
  plus: icon(
    22,
    22,
    'M8.7 1.6L13.2 1.3L13 8.8L20.6 8.6L20.9 13L13.2 13.2L13.4 20.5L8.9 20.8L8.8 13.3L1.3 13.5L1.2 9.1L8.9 8.9Z',
  ),
  plusOff: {
    ...icon(
      24,
      24,
      'M9.7 2.6L14.2 2.3L14 9.8L21.6 9.6L21.9 14L14.2 14.2L14.4 21.5L9.9 21.8L9.8 14.3L2.3 14.5L2.2 10.1L9.9 9.9Z',
    ),
    outline: true,
  },
  check: icon(20, 18, 'M1 9.6L4.2 6.8L8 11L16.4 1L19.3 3.3L8.3 17Z'),
  more: icon(
    28,
    8,
    'M1 4L3.6 1L6.6 3.7L4 7ZM11 4.2L13.8 1.1L16.7 4L14 7ZM21.2 4L24 1.2L27 4.1L24.2 7Z',
  ),
  /** The loose tip of a signpost: this row takes you somewhere. */
  open: icon(15, 36, 'M0.5 1.2L6.3 0.3L14.6 18.3L5.8 35.7L0 34.6L6.6 18Z'),
  down: icon(36, 15, 'M34.8 0.5L35.7 6.3L17.7 14.6L0.3 5.8L1.4 0L18 6.6Z'),
  /** Behind a number in the tab bar. */
  tag: icon(26, 28, 'M1 1.5L25 0.8L25.3 19L13.2 27L0.8 19.5Z'),
  /** Only for an exact meeting point after acceptance, never for a region. */
  pin: {
    viewBox: '-14 -41 28 42',
    width: 28,
    height: 42,
    d: 'M0 0L-7 -12L-13 -22.5L-11.5 -33L-4 -39.5L5 -39L12 -32.5L13 -22L7.5 -12.5ZM-0.5 -31L-5.5 -25.5L0 -20L5.5 -26Z',
    evenOdd: true,
  },
} satisfies Record<string, IconShape>;

export type IconName = keyof typeof ICONS;

export const WEEK_WIDTH = 52;
export const WEEK_HEIGHT = 17;

/** Seven strokes, Monday (0) to Sunday (6); the long one is the day of the event. */
export function weekPath(day: number): string {
  const random = seeded(`sem${day}`);
  const strokes = Array.from({ length: 7 }, (_, i) => {
    const x = 3.5 + (i * (WEEK_WIDTH - 7)) / 6;
    const long = i === day;
    const top = long ? 0 : 6;
    const end: Point = [x + (random() - 0.5), long ? 17 : 15];
    return gouge([x, top], end, long ? 8 : 3.4, random);
  });
  return mergedPath(strokes);
}
