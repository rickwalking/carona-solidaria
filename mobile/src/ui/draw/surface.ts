import { cutSide, polygonPath, seeded, softLine, type Point } from './knife';

/** Cut shapes, generated at their real size in dp (DESIGN.md section 4). Never stretch one. */

const TIP_RATIO = 0.42;
const MAX_TIP = 28;

/** How far the point of a signpost reaches into its right end. */
export const tipLength = (height: number) => Math.min(height * TIP_RATIO, MAX_TIP);

/** The signpost: a slab whose right end is cut to a point. */
export function slabPath(
  width: number,
  height: number,
  seed: string,
  tip = tipLength(height),
  depth = 1,
): string {
  const random = seeded(seed);
  const m = 1.5;
  const topRight: Point = [width - tip, m + 1];
  const point: Point = [width - m, height * 0.52];
  const bottomRight: Point = [width - tip - 2, height - m];
  return polygonPath([
    ...cutSide(random, [m, m], topRight, depth),
    ...cutSide(random, topRight, point, depth * 0.5),
    ...cutSide(random, point, bottomRight, depth * 0.5),
    ...cutSide(random, bottomRight, [m, height - m], depth),
    ...cutSide(random, [m, height - m], [m, m], depth),
  ]);
}

/** A plain cut block: a key of the counter, a chosen option, a name plate. */
export function blockPath(width: number, height: number, seed: string, depth = 1): string {
  const random = seeded(seed);
  const m = 1.4;
  return polygonPath([
    ...cutSide(random, [m, m], [width - m, m], depth),
    ...cutSide(random, [width - m, m], [width - m, height - m], depth),
    ...cutSide(random, [width - m, height - m], [m, height - m], depth),
    ...cutSide(random, [m, height - m], [m, m], depth),
  ]);
}

/** A cut line, uneven in width. */
export function rulePath(width: number, height: number, seed: string): string {
  const random = seeded(seed);
  return polygonPath([
    ...cutSide(random, [0, height * 0.25], [width, height * 0.25], height * 0.2),
    [width, height * 0.25],
    [width, height * 0.7],
    ...cutSide(random, [width, height * 0.75], [0, height * 0.75], height * 0.25),
    [0, height * 0.7],
  ]);
}

export const EDGE_HEIGHT = 9;

/** Lower edge of the header field: `fill` closes the field, `line` is the carved line. */
export function edgePaths(width: number, seed: string): { fill: string; line: string } {
  const cuts = [...cutSide(seeded(seed), [width, 4], [0, 4], 2.6), [0, 4] as const];
  const line = softLine(cuts);
  return { fill: `${line}L0 0H${width}Z`, line };
}

/** The gap that sets the tip of a signpost loose while it is sending. */
export function looseTipPath(width: number, height: number): string {
  const x = width - tipLength(height) - 16;
  return polygonPath([
    [x, 0],
    [x + 8, 0],
    [x + 3, height / 2],
    [x + 8, height],
    [x, height],
    [x - 4, height / 2],
  ]);
}
