import * as Location from 'expo-location';

import { areaOf, distanceBetween, locateOnce, willAskForPermission } from '@/lib/location';

import { AREA, EXACT } from '../support/passenger';

describe('the region of a place', () => {
  // The same places and answers as in the tests of the API (`tests/unit/caronas`).
  it.each([
    [-10.5, -20.25, -10.501874, -20.250257],
    [-23.5, -46.6, -23.501624, -46.601561],
    [0, 0, 0.002248, 0.002248],
    [60.123, 179.999, 60.122158, 179.995487],
    [-89.99, 10, -89.988758, 11.25],
  ])('of %f, %f is the one of the API', (lat, lng, areaLat, areaLng) => {
    expect(areaOf({ lat, lng })).toEqual({ lat: areaLat, lng: areaLng });
  });

  it('stays the same when it is taken again, and is up to 360 m away', () => {
    expect(areaOf(EXACT)).toEqual(AREA);
    expect(areaOf(AREA)).toEqual(AREA);
    expect(distanceBetween(EXACT, AREA)).toBeGreaterThan(0);
    expect(distanceBetween(EXACT, AREA)).toBeLessThan(360);
  });
});

it('measures along the surface of the earth', () => {
  expect(distanceBetween({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111_195, -1);
  expect(distanceBetween({ lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 })).toBeCloseTo(111_195, -1);
  expect(distanceBetween(AREA, AREA)).toBe(0);
});

describe('where the phone is', () => {
  const permission = (answer: object) =>
    ({ granted: true, canAskAgain: true, ...answer }) as Location.LocationPermissionResponse;
  const ask = jest.mocked(Location.requestForegroundPermissionsAsync);
  const find = jest.mocked(Location.getCurrentPositionAsync);

  it.each([
    [{ granted: true, canAskAgain: true }, false],
    [{ granted: false, canAskAgain: true }, true],
    // The phone does not ask twice.
    [{ granted: false, canAskAgain: false }, false],
  ])('would ask the member, with %j: %s', async (answer, expected) => {
    jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValueOnce(permission(answer));
    await expect(willAskForPermission()).resolves.toBe(expected);
  });

  it.each([
    [{}, false],
    [{ ios: { accuracy: 'full' } }, false],
    [{ ios: { accuracy: 'reduced' } }, true],
    [{ android: { accuracy: 'coarse' } }, true],
  ])('is found once, with %j', async (answer, approximate) => {
    ask.mockResolvedValueOnce(permission(answer));
    await expect(locateOnce()).resolves.toEqual({
      kind: 'found',
      point: { lat: -23.5, lng: -46.6 },
      approximate,
    });
    expect(find).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('is not asked for without permission (again: %s)', async (canAskAgain) => {
    ask.mockResolvedValueOnce(permission({ granted: false, canAskAgain }));
    await expect(locateOnce()).resolves.toEqual({ kind: 'denied', blocked: !canAskAgain });
    expect(find).not.toHaveBeenCalled();
  });

  it('is given up after 10 seconds', async () => {
    jest.useFakeTimers();
    try {
      find.mockReturnValueOnce(new Promise(() => undefined));
      const answer = jest.fn();
      void locateOnce().then(answer);
      await jest.advanceTimersByTimeAsync(9_900);
      expect(answer).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(200);
      expect(answer).toHaveBeenCalledWith({ kind: 'unavailable' });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not pass on what the phone says about an error', async () => {
    find.mockRejectedValueOnce(new Error('no fix near -23.51234, -46.61234'));
    await expect(locateOnce()).resolves.toEqual({ kind: 'unavailable' });
  });
});
