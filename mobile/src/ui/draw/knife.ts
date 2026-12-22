/**
 * Geometry shared by every drawing: a seeded random source and the wobble of a hand-held
 * knife. Everything is a pure function of its seed, so an edge never changes between renders.
 */
export type Point = readonly [x: number, y: number];
export type Polygon = readonly Point[];
export type Random = () => number;

/** FNV-1a with a final mix, 32-bit unsigned (DESIGN.md section 7). */
export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  }
  return (h ^ (h >>> 15)) >>> 0;
}

export function seeded(seed: string): Random {
  let a = hash(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random value around 1: `spread` 0.1 gives 0.95 to 1.05. */
export const about = (random: Random, spread: number) => 1 + (random() - 0.5) * spread;

const round = (value: number) => Number(value.toFixed(2));
const pair = ([x, y]: Point) => `${round(x)} ${round(y)}`;

export function polygonPath(points: Polygon): string {
  return `M${points.map(pair).join('L')}Z`;
}

/** Twice the signed area. */
function winding(points: Polygon): number {
  return points.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = points[(i + 1) % points.length] ?? [x, y];
    return sum + x * nextY - nextX * y;
  }, 0);
}

/**
 * Several polygons as one path. They all get the same winding, so where two of them overlap
 * (neighbouring quarters do, by a hair) the overlap is filled instead of cut out.
 */
export function mergedPath(polygons: readonly Polygon[]): string {
  return polygons.map((p) => polygonPath(winding(p) < 0 ? [...p].reverse() : p)).join('');
}

/** Slow wobble along 0..1: random knots, eased between them. */
export function wobble(random: Random, knots: number): (t: number) => number {
  const values = Array.from({ length: knots + 2 }, () => random() * 2 - 1);
  return (t) => {
    const x = t * knots;
    const i = Math.min(knots - 1, Math.floor(x));
    const f = x - i;
    const eased = f * f * (3 - 2 * f);
    return (values[i] ?? 0) * (1 - eased) + (values[i + 1] ?? 0) * eased;
  };
}

/** Moves every point by up to `amount` in both directions. */
export function jitter(points: Polygon, random: Random, amount: number): Polygon {
  return points.map(([x, y]): Point => [
    x + (random() * 2 - 1) * amount,
    y + (random() * 2 - 1) * amount,
  ]);
}

const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/** A closed outline with its corners rounded by the blade. */
export function smoothPath(points: Polygon): string {
  const last = points.at(-1);
  const first = points[0];
  if (!last || !first) return '';
  const curves = points.map((p, i) => `Q${pair(p)} ${pair(middle(p, points[i + 1] ?? first))}`);
  return `M${pair(middle(last, first))}${curves.join('')}Z`;
}

/** The same rounding on an open line, from the first point to the last. */
export function softLine(points: Polygon): string {
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last) return '';
  const curves = points
    .slice(1, -1)
    .map((p, i) => `Q${pair(p)} ${pair(middle(p, points[i + 2] ?? last))}`);
  return `M${pair(first)}${curves.join('')}L${pair(last)}`;
}

/** One gouge: a lens from `a` to `b`, thicker near one end, never quite straight. */
export function gouge(a: Point, b: Point, width: number, random: Random): Polygon {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  const steps = 9;
  const peak = 0.55 + random() * 0.2;
  const near: Point[] = [];
  const far: Point[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const lens = Math.pow(Math.sin(Math.PI * Math.pow(t, peak)), 0.8);
    // sin(π) is a hair off zero and can come out negative: no width there.
    const half = ((Number.isNaN(lens) ? 0 : width * lens) * (0.94 + random() * 0.12)) / 2;
    near.push([a[0] + dx * t + nx * half, a[1] + dy * t + ny * half]);
    far.unshift([a[0] + dx * t - nx * half, a[1] + dy * t - ny * half]);
  }
  return [...near, ...far];
}

/** One side of a cut shape: straight between cuts, a cut about every 44 dp. */
export function cutSide(random: Random, from: Point, to: Point, depth: number): Point[] {
  const [x0, y0] = from;
  const [x1, y1] = to;
  const length = Math.hypot(x1 - x0, y1 - y0) || 1;
  const cuts = Math.max(2, Math.round(length / 44));
  const nx = -(y1 - y0) / length;
  const ny = (x1 - x0) / length;
  return Array.from({ length: cuts }, (_, i): Point => {
    const e = (random() * 2 - 1) * depth;
    const t = i / cuts;
    return [x0 + (x1 - x0) * t + nx * e, y0 + (y1 - y0) * t + ny * e];
  });
}
