import { CAR_BOX_WITH_TRACK, carParts, type CarState } from '@/ui/draw/car';
import { DIRECTION_ICONS, ICONS, weekPath } from '@/ui/draw/icons';
import { hash, seeded } from '@/ui/draw/knife';
import { blockPath, edgePaths, looseTipPath, rulePath, slabPath } from '@/ui/draw/surface';
import {
  appMarkPaths,
  eventPaths,
  ghostPath,
  halfPaths,
  isTileNumber,
  moduleOf,
  TILE_COUNT,
  tileOfMember,
} from '@/ui/draw/tile';

// DESIGN.md section 7. The server tests the same three.
it.each([
  ['00000000-0000-4000-8000-000000000001', 3480331074, 66, 'oitavada', 'raios', 'anel'],
  ['00000000-0000-4000-8000-000000000002', 3463553263, 79, 'placa', 'aro', 'anel'],
  ['3f2504e0-4f89-41d3-9a0c-0305e82c3301', 3905277369, 105, 'arco', 'raios', 'duplo'],
])('member %s has h %i and tile %i', (id, h, tile, cut, band, centre) => {
  expect(hash(id)).toBe(h);
  expect(tileOfMember(id)).toBe(tile);
  expect(moduleOf(tile)).toEqual({ cut, band, centre });
});

it('has 168 different tiles, drawn the same every time', () => {
  const draw = () =>
    Array.from({ length: TILE_COUNT }, (_, tile) =>
      JSON.stringify(halfPaths(tile, 'left', 'full')),
    );
  const first = draw();
  expect(new Set(first).size).toBe(168);
  expect(draw()).toEqual(first);
  expect(halfPaths(66, 'left', 'full')).not.toEqual(halfPaths(66, 'right', 'full'));
});

it.each([-1, 168, 1.5, NaN])('refuses the tile number %p', (value) => {
  expect(isTileNumber(value)).toBe(false);
  expect(() => moduleOf(value)).toThrow(RangeError);
});

const numbersIn = (path: string) => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

it('draws every shape from numbers only, at the size it is given', () => {
  const paths = [
    slabPath(320, 56, 'a'),
    slabPath(2, 2, 'a'),
    blockPath(120, 48, 'a'),
    rulePath(320, 5, 'a'),
    looseTipPath(320, 56),
    ghostPath(2),
    ghostPath(4),
    ...Object.values(edgePaths(390, 'a')),
    ...Object.values(eventPaths('culto', true)),
    ...Object.values(eventPaths('oracao', false)),
    ...Object.values(appMarkPaths()).flatMap((half) => Object.values(half)),
    ...[0, 1, 2, 3, 4, 5, 6].map(weekPath),
    ...[...Object.values(ICONS), ...Object.values(DIRECTION_ICONS)].map(({ d }) => d),
  ];
  for (const path of paths) {
    expect(path).toMatch(/^M/);
    expect(path).not.toMatch(/NaN|undefined|Infinity/);
  }
  expect(Math.max(...numbersIn(slabPath(320, 56, 'a')))).toBeLessThanOrEqual(324);
  expect(slabPath(320, 56, 'a')).toBe(slabPath(320, 56, 'a'));
  expect(slabPath(320, 56, 'a')).not.toBe(slabPath(320, 56, 'b'));
  expect(new Set([0, 1, 2, 3, 4, 5, 6].map(weekPath)).size).toBe(7);
  expect(seeded('x')()).toBe(seeded('x')());
});

describe('the car', () => {
  const state = (changes: Partial<CarState>): CarState => ({
    offered: 4,
    taken: 0,
    you: null,
    yours: 0,
    direction: 'to_event',
    ...changes,
  });
  const blue = (changes: Partial<CarState>) =>
    carParts(state(changes)).filter(({ fill }) => fill === 'you').length;

  it('marks your seat, whether you ride or drive, and nobody else’s', () => {
    expect(blue({ taken: 2 })).toBe(0);
    expect(blue({ taken: 1, you: 'driver' })).toBeGreaterThan(0);
    expect(blue({ taken: 2, you: 'rider', yours: 1 })).toBeGreaterThan(0);
    expect(blue({ taken: 2, you: 'rider', yours: 2 })).toBeGreaterThan(
      blue({ taken: 2, you: 'rider', yours: 1 }),
    );
  });

  it('looks different for every direction and every number of seats', () => {
    const drawings = [
      ...(['to_event', 'from_event', 'round_trip'] as const).map((direction) =>
        state({ direction }),
      ),
      ...[1, 2, 3].map((offered) => state({ offered })),
      ...[1, 2, 3, 4].map((taken) => state({ taken })),
    ].map((car) => JSON.stringify(carParts(car)));
    expect(new Set(drawings).size).toBe(drawings.length);
    expect(drawings.join()).not.toMatch(/NaN|undefined/);
    expect(CAR_BOX_WITH_TRACK.width).toBe(140);
  });
});
