import {
  gouge,
  jitter,
  mergedPath,
  polygonPath,
  seeded,
  smoothPath,
  type Point,
  type Polygon,
  type Random,
} from './knife';

export type Direction = 'to_event' | 'from_event' | 'round_trip';

/** The most seats the drawing shows. With more, the text gives the number. */
export const MAX_DRAWN_SEATS = 4;

export interface CarState {
  /** Seats offered. The others are not drawn. */
  offered: number;
  taken?: number;
  /** Whose seat is blue: the driver's, or the first `yours` taken ones. */
  you?: 'driver' | 'rider' | null;
  /** How many of the taken seats are yours, as a rider. All of them by default. */
  yours?: number;
  direction?: Direction;
}

/** What a part is painted with; `you` and `onYou` mark your seat. */
export type CarPaint = 'ink' | 'paper' | 'you' | 'onYou';

export interface CarPart {
  d: string;
  fill?: CarPaint;
  stroke?: CarPaint;
  strokeWidth?: number;
}

export const CAR_BOX = { x: 0, y: 0, width: 100, height: 194 };
/** Room for the track of the return trip, so cars line up in a list. */
export const CAR_BOX_WITH_TRACK = { x: -20, y: -15, width: 140, height: 209 };

/** Front passenger, then the back seat. */
const SEATS: readonly Point[] = [
  [69, 99],
  [27.5, 133],
  [50, 134],
  [72.5, 133],
];
const FRONT_WIDTH = 24;
const BACK_WIDTH = 19.5;

const seat = (x: number, y: number, w: number, random: Random): Polygon =>
  jitter(
    [
      [x - w * 0.42, y - 14],
      [x + w * 0.42, y - 14.5],
      [x + w / 2, y - 10],
      [x + w * 0.48, y + 9],
      [x + w / 2, y + 15],
      [x - w / 2, y + 15.5],
      [x - w * 0.48, y + 9],
      [x - w / 2, y - 10],
    ],
    random,
    0.7,
  );

const person = (x: number, y: number, w: number, random: Random): Polygon =>
  jitter(
    [
      [x - w * 0.38, y + 7],
      [x - w * 0.4, y + 1],
      [x - w * 0.3, y - 2.5],
      [x - w * 0.17, y - 3],
      [x - w * 0.24, y - 6.5],
      [x - w * 0.18, y - 10.5],
      [x, y - 12],
      [x + w * 0.18, y - 10.5],
      [x + w * 0.24, y - 6.5],
      [x + w * 0.17, y - 3],
      [x + w * 0.3, y - 2.5],
      [x + w * 0.4, y + 1],
      [x + w * 0.38, y + 7],
      [x, y + 9.5],
    ],
    random,
    0.35,
  );

const BODY: Polygon = [
  [24, 5],
  [50, 1],
  [76, 5],
  [89, 14],
  [92, 34],
  [91, 62],
  [93, 100],
  [93, 150],
  [91, 176],
  [80, 190],
  [50, 193],
  [20, 190],
  [9, 176],
  [7, 150],
  [7, 100],
  [9, 62],
  [8, 34],
  [11, 14],
];

const MIRRORS: readonly Polygon[] = [
  [
    [10, 60],
    [1, 64],
    [0.5, 71],
    [10, 71],
  ],
  [
    [90, 60],
    [99, 64],
    [99.5, 71],
    [90, 71],
  ],
];

const LAMPS: readonly Polygon[] = [
  [
    [17, 12],
    [29, 8],
    [27, 14],
    [16, 20],
  ],
  [
    [83, 12],
    [71, 8],
    [73, 14],
    [84, 20],
  ],
];

const WINDSCREEN: Polygon = [
  [18, 55],
  [34, 50],
  [50, 48.5],
  [66, 50],
  [82, 55],
  [77, 71],
  [50, 67.5],
  [23, 71],
];

const REAR_WINDOW: Polygon = [
  [22, 163],
  [50, 166],
  [78, 163],
  [81, 175],
  [50, 179],
  [19, 175],
];

const TRACK =
  'M109 178C110 130 111 80 110 42C108 2 84 -9 50 -9C16 -9 -8 2 -9 42C-10 70 -9 96 -9 122';
const TRACK_TIP = 'M-19 117L1 119.5L-8 148Z';

/**
 * A car seen from above, in back to front order. It faces the way it travels: up to the event,
 * down for home. The driver always sits in the front left seat, behind the wheel.
 */
export function carParts(state: CarState): CarPart[] {
  const { offered, taken = 0, you = null, direction = 'to_event', yours = taken } = state;
  const random = seeded('carro');
  const home = direction === 'from_event';
  // Half a turn around the middle of the car.
  const face = (points: Polygon): Polygon =>
    home ? points.map(([x, y]): Point => [100 - x, 194 - y]) : points;

  const parts: CarPart[] = [
    { d: smoothPath(face(jitter(BODY, random, 0.8))), fill: 'ink' },
    { d: mergedPath(MIRRORS.map(face)), fill: 'ink' },
  ];
  const carved: Polygon[] = [
    ...LAMPS,
    gouge([33, 18], [30, 42], 2.6, random),
    gouge([67, 18], [70, 42], 2.6, random),
    jitter(WINDSCREEN, random, 0.6),
    jitter(REAR_WINDOW, random, 0.6),
  ];
  parts.push({ d: mergedPath(carved.map(face)), fill: 'paper' });
  if (direction === 'round_trip') {
    parts.push({ d: TRACK, stroke: 'ink', strokeWidth: 6.5 }, { d: TRACK_TIP, fill: 'ink' });
  }

  const addSeat = ([x, y]: Point, width: number, occupied: boolean, mine: boolean) => {
    parts.push({ d: polygonPath(face(seat(x, y, width, random))), fill: mine ? 'you' : 'paper' });
    if (occupied) {
      const sitter = face(person(x, y + 1, width, random));
      parts.push({ d: polygonPath(sitter), fill: mine ? 'onYou' : 'ink' });
    }
  };

  addSeat([31, 99], FRONT_WIDTH, true, you === 'driver');
  const [a, b, c] = face([
    [23, 80.5],
    [31, 73.5],
    [39, 80.5],
  ]);
  if (a && b && c) {
    parts.push({
      d: `M${a.join(' ')}Q${b.join(' ')} ${c.join(' ')}`,
      stroke: 'paper',
      strokeWidth: 3,
    });
  }
  SEATS.slice(0, Math.min(offered, MAX_DRAWN_SEATS)).forEach((position, i) => {
    const occupied = i < taken;
    const mine = occupied && you === 'rider' && i < yours;
    addSeat(position, i === 0 ? FRONT_WIDTH : BACK_WIDTH, occupied, mine);
  });
  return parts;
}
