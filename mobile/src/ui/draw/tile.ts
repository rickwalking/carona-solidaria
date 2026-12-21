import tokens from '../tokens.json';
import {
  about,
  gouge,
  hash,
  mergedPath,
  polygonPath,
  seeded,
  wobble,
  type Point,
  type Polygon,
  type Random,
} from './knife';

/**
 * The azulejo tile (DESIGN.md sections 1 and 7). One module is a quarter of a figure. Its
 * outline always starts and ends at the same distance from the centre, so any quarter joins
 * any other. A person is a quarter and its mirror image; an event is four turned quarters.
 */
const JOINT = tokens.tile.joint;
const QUARTER = Math.PI / 2;
/** Overlap at a joint, so two shapes that touch never show a gap. */
const OVERLAP = 0.005;
const SEAM_LIMIT = 0.01;

export const TILE_COUNT = tokens.tile.variants;

type Outline = (t: number) => number;

/** Distance from the centre along a straight cut between two corners given as (radius, t). */
function straightCuts(...corners: Point[]): Outline {
  return (t) => {
    const m = t > 0.5 ? 1 - t : t;
    const angle = m * QUARTER;
    const next = corners.findIndex(([, at], i) => i > 0 && m <= at + 1e-9);
    const from = corners[next - 1];
    const to = corners[next];
    if (!from || !to) return corners.at(-1)?.[0] ?? JOINT;
    const [r0, a0] = [from[0], from[1] * QUARTER];
    const [r1, a1] = [to[0], to[1] * QUARTER];
    return (r0 * r1 * Math.sin(a1 - a0)) / (r0 * Math.sin(angle - a0) + r1 * Math.sin(a1 - angle));
  };
}

const square: Outline = (t) => JOINT / Math.max(Math.cos(t * QUARTER), Math.sin(t * QUARTER));
const pointedArch = straightCuts([JOINT, 0], [0.74, 0.2], [1.12, 0.5]);

const CUTS: Record<string, Outline> = {
  arco: () => JOINT,
  foliada: (t) =>
    JOINT +
    0.05 * Math.sin(Math.PI * t) -
    0.17 * (1 - Math.pow(Math.abs(Math.cos(2 * Math.PI * t)), 0.6)),
  placa: (t) => Math.min(square(t), 1.08),
  oitavada: straightCuts([JOINT, 0], [0.94, 0.5]),
  estrela: straightCuts([JOINT, 0], [0.66, 0.25], [1.02, 0.5]),
  ogiva: (t) => {
    const m = t > 0.5 ? 1 - t : t;
    return pointedArch(t) + 0.09 * Math.sin(Math.PI * Math.max(0, (m - 0.2) / 0.3));
  },
  recorte: (t) => {
    const p = Math.abs(t - 0.5) * QUARTER;
    const distance = 1.216;
    const k = 0.44 ** 2 - (distance * Math.sin(p)) ** 2;
    return k > 0 ? Math.min(square(t), distance * Math.cos(p) - Math.sqrt(k)) : square(t);
  },
};

const outlineOf = (cut: string): Outline => CUTS[cut] ?? (() => JOINT);

/** A point in the quarter: `t` 0..1 along the quarter turn, `d` from the centre. */
const at = (t: number, d: number): Point => [
  -Math.cos(t * QUARTER) * d,
  -Math.sin(t * QUARTER) * d,
];

function figureOutline(cut: string, seed: string): Polygon {
  const shake = wobble(seeded(seed + cut), 9);
  const distance = outlineOf(cut);
  const steps = 56;
  const points: Point[] = [
    [OVERLAP, OVERLAP],
    [-JOINT, OVERLAP],
  ];
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    points.push(at(t, distance(t) + shake(t) * 0.018 * Math.sin(Math.PI * t)));
  }
  points.push([OVERLAP, -JOINT]);
  return points;
}

/** Quarter disc at the centre, so the quarters share a hub. */
function hub(radius: number, random: Random): Polygon {
  const shake = wobble(random, 4);
  const points: Point[] = [
    [SEAM_LIMIT, SEAM_LIMIT],
    [-radius, SEAM_LIMIT],
  ];
  for (let i = 1; i < 10; i += 1) points.push(at(i / 10, radius + 0.012 * shake(i / 10)));
  points.push([SEAM_LIMIT, -radius]);
  return points;
}

const clampToSeam = (points: Polygon): Polygon =>
  points.map(([x, y]): Point => [Math.min(SEAM_LIMIT, x), Math.min(SEAM_LIMIT, y)]);

function kite(t: number, d: number, a: number, b: number, random: Random): Polygon {
  const [cx, cy] = at(t, d);
  const [ux, uy] = at(t, 1);
  const [vx, vy] = [-uy, ux];
  const j = () => about(random, 0.12);
  const offsets: Point[] = [
    [ux * a * j(), uy * a * j()],
    [vx * b * j(), vy * b * j()],
    [-ux * a * j(), -uy * a * j()],
    [-vx * b * j(), -vy * b * j()],
  ];
  return clampToSeam(offsets.map(([x, y]): Point => [cx + x, cy + y]));
}

function ring(d: number, halfWidth: number, random: Random): Polygon {
  const shake = wobble(random, 5);
  const outer: Point[] = [];
  const inner: Point[] = [];
  for (let i = -1; i <= 17; i += 1) {
    const t = i / 16;
    const k = halfWidth * (1 + 0.18 * shake(Math.min(1, Math.max(0, t))));
    outer.push(at(t, d + k));
    inner.unshift(at(t, d - k));
  }
  return clampToSeam([...outer, ...inner]);
}

/** A shape around the ray at `t`, given as (distance along the ray, offset to its side). */
function radial(t: number, points: readonly Point[]): Polygon {
  const [ux, uy] = at(t, 1);
  return points.map(([d, k]): Point => [ux * d - uy * k, uy * d + ux * k]);
}

function bandMarks(band: string, limit: Outline, random: Random): Polygon[] {
  switch (band) {
    case 'janelas':
      return [0.17, 0.5, 0.83].map((t) => {
        const a = 0.36;
        const b = Math.min(0.72, limit(t) - 0.13);
        const h = b - a;
        const j = () => about(random, 0.1);
        return radial(t, [
          [a, -0.045],
          [a + h * 0.62, -0.085 * j()],
          [a + h * 0.86, -0.06 * j()],
          [b, 0],
          [a + h * 0.86, 0.06 * j()],
          [a + h * 0.62, 0.085 * j()],
          [a, 0.045],
        ]);
      });
    case 'raios':
      return Array.from({ length: 6 }, (_, i) => {
        const t = (i + 0.5) / 6;
        const b = Math.min(0.7, limit(t) - 0.12);
        return radial(t, [
          [0.38, -0.014],
          [b, -0.034 * about(random, 0.3)],
          [b + 0.02, 0],
          [b, 0.034 * about(random, 0.3)],
          [0.38, 0.014],
        ]);
      });
    case 'serra':
      return Array.from({ length: 4 }, (_, i) =>
        radial((i + 0.5) / 4, [
          [0.4, -0.085],
          [0.4 + (random() - 0.5) * 0.02, 0.085],
          [0.6 + (random() - 0.5) * 0.03, 0],
        ]),
      );
    case 'aro':
      return [ring(0.5, 0.05, random)];
    case 'contas':
      return [0.125, 0.375, 0.625, 0.875].map((t) => {
        const [cx, cy] = at(t, 0.52);
        return Array.from({ length: 9 }, (_, i): Point => {
          const angle = (i / 9) * 2 * Math.PI;
          const d = 0.07 * about(random, 0.16);
          return [cx + Math.cos(angle) * d, cy + Math.sin(angle) * d];
        });
      });
    case 'losangos':
      return [0, 0.5, 1].map((t) => kite(t, 0.5, 0.15, 0.1, random));
    default:
      return [];
  }
}

function centreMarks(centre: string, random: Random): Polygon[] {
  switch (centre) {
    case 'cheio':
      return [hub(0.23, random)];
    case 'anel':
      return [ring(0.22, 0.036, random)];
    case 'duplo':
      return [hub(0.1, random), ring(0.24, 0.032, random)];
    default:
      return [];
  }
}

/** The small round that four neighbouring tiles would complete. */
function cornerPiece(seed: string): Polygon {
  const random = seeded(`${seed}corner`);
  const points: Point[] = [
    [-1, -1],
    [-0.8, -1],
  ];
  for (let i = 1; i < 6; i += 1) {
    const angle = (i / 6) * QUARTER;
    const d = 0.2 * about(random, 0.1);
    points.push([-1 + Math.cos(angle) * d, -1 + Math.sin(angle) * d]);
  }
  points.push([-1, -0.8]);
  return points;
}

/** Ridges the gouge leaves behind in a carved (page-coloured) ground. */
function ridges(seed: string, cut: string): Polygon[] {
  const random = seeded(`${seed}ridge`);
  const distance = outlineOf(cut);
  const marks: Polygon[] = [];
  for (let i = 0; i < 4; i += 1) {
    const t = 0.22 + random() * 0.56;
    const border = 1 / Math.max(Math.cos(t * QUARTER), Math.sin(t * QUARTER));
    const d = distance(t) + 0.09 + random() * 0.1;
    if (d + 0.1 < Math.min(border - 0.04, 1.14)) {
      const end = Math.min(d + 0.1 + random() * 0.12, Math.min(border - 0.03, 1.12));
      marks.push(gouge(at(t, d), at(t + 0.02, end), 0.02, random));
    }
  }
  return marks;
}

export interface Module {
  cut: string;
  band: string;
  centre: string;
}

interface Detail {
  /** The corner pieces; left out below 24 dp or without a ground. */
  corners: boolean;
  /** The small ridges; only on the other person's ground, from 60 dp up. */
  ridges: boolean;
}

interface Quarter {
  figure: Polygon[];
  gouges: Polygon[];
}

function quarter({ cut, band, centre }: Module, seed: string, detail: Detail): Quarter {
  const random = seeded(`${seed}${band}/${centre}`);
  return {
    figure: [
      figureOutline(cut, seed),
      ...(detail.corners ? [cornerPiece(seed)] : []),
      ...(detail.ridges ? ridges(seed, cut) : []),
    ],
    gouges: [...bandMarks(band, outlineOf(cut), random), ...centreMarks(centre, random)],
  };
}

/** Radius of a figure in drawing units. The view box scales it to its size in dp. */
export const UNIT = 100;

type Placement = (point: Point) => Point;

function place(quarters: readonly (readonly [Quarter, Placement])[]): TilePaths {
  const collect = (part: keyof Quarter) =>
    mergedPath(quarters.flatMap(([q, to]) => q[part].map((polygon) => polygon.map(to))));
  return { figure: collect('figure'), gouges: collect('gouges') };
}

/** `figure` is inked, `gouges` are cut out of it and show the ground. */
export interface TilePaths {
  figure: string;
  gouges: string;
}

export function isTileNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < TILE_COUNT;
}

/** The three parts of a tile number (DESIGN.md section 7). The order never changes. */
export function moduleOf(tile: number): Module {
  if (!isTileNumber(tile)) throw new RangeError('A tile is a whole number from 0 to 167');
  const { cuts, bands, centres } = tokens.tile;
  return {
    cut: cuts[tile % 7] ?? '',
    band: bands[Math.floor(tile / 7) % 6] ?? '',
    centre: centres[Math.floor(tile / 42)] ?? '',
  };
}

/**
 * The member's own tile from their own id. For anybody else the API sends the number: the app
 * never needs another member's id. Do not log or track the id or the number.
 */
export function tileOfMember(memberId: string): number {
  return hash(memberId.toLowerCase()) % TILE_COUNT;
}

export type Side = 'left' | 'right';

/** A person: `left` opens to the right and is always "you", `right` is the other person. */
export function drawHalf(module: Module, seed: string, side: Side, detail: Detail): TilePaths {
  const x = side === 'left' ? 1 : -1;
  const originX = side === 'left' ? UNIT : 0;
  const to =
    (y: 1 | -1): Placement =>
    ([px, py]) => [originX + px * x * UNIT, UNIT + py * y * UNIT];
  return place([
    [quarter(module, `${seed}a`, detail), to(1)],
    [quarter(module, `${seed}b`, detail), to(-1)],
  ]);
}

const halves = new Map<string, TilePaths>();

export type HalfDetail = 'plain' | 'corners' | 'full';

export function halfPaths(tile: number, side: Side, detail: HalfDetail): TilePaths {
  const key = `${tile}|${side}|${detail}`;
  let paths = halves.get(key);
  if (!paths) {
    paths = drawHalf(moduleOf(tile), String(tile), side, {
      corners: detail !== 'plain',
      ridges: detail === 'full' && side === 'right',
    });
    halves.set(key, paths);
  }
  return paths;
}

const TURNS: readonly Placement[] = [
  ([x, y]) => [x, y],
  ([x, y]) => [-y, x],
  ([x, y]) => [-x, -y],
  ([x, y]) => [y, -x],
];

export type EventFigureKind = 'culto' | 'oracao';

const EVENTS: Record<EventFigureKind, Module> = {
  culto: { cut: 'foliada', band: 'janelas', centre: 'cheio' },
  oracao: { cut: 'estrela', band: 'aro', centre: 'duplo' },
};

function turned(module: Module, seed: string, turns: readonly number[], corners: boolean) {
  return place(
    turns.map((q) => [
      quarter(module, `${seed}${q}`, { corners, ridges: false }),
      (point) => {
        const [x, y] = (TURNS[q] ?? TURNS[0]!)(point);
        return [UNIT + x * UNIT, UNIT + y * UNIT];
      },
    ]),
  );
}

const events = new Map<string, TilePaths>();

/** A whole figure: four quarters turned around one centre, one composition per series. */
export function eventPaths(kind: EventFigureKind, corners: boolean): TilePaths {
  const key = `${kind}|${corners}`;
  let paths = events.get(key);
  if (!paths) {
    paths = turned(EVENTS[kind], kind, [0, 1, 2, 3], corners);
    events.set(key, paths);
  }
  return paths;
}

/** The app's own mark: one figure, half on your ground and half on the page. */
export function appMarkPaths(): { left: TilePaths; right: TilePaths } {
  return {
    left: turned(EVENTS.culto, 'igreja', [0, 3], true),
    right: turned(EVENTS.culto, 'igreja', [1, 2], true),
  };
}

/** The empty outline of a half or whole figure that is not there (yet). */
export function ghostPath(quarters: 2 | 4): string {
  const shake = wobble(seeded('ghost'), 9);
  const points = Array.from({ length: quarters * 14 + 1 }, (_, i): Point => {
    const a = i / 14;
    const d = 0.9 + 0.03 * Math.sin(Math.PI * (a % 1)) + 0.025 * shake((i % 56) / 56);
    return [Math.sin(a * QUARTER) * d * UNIT, -Math.cos(a * QUARTER) * d * UNIT];
  });
  return polygonPath(points);
}
