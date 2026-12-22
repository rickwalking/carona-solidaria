import { DEGREE_M, distanceBetween, REGION_RADIUS_M, type Point } from '@/lib/location';

/** The part of the world that a map shows, as `react-native-maps` takes it. */
export interface MapView {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
}

/** About 1.5 km from top to bottom: streets with names. */
const CLOSE = 0.014;
/** Room around the outermost regions, for their circles and names. */
const MARGIN = 1.5;
/** The whole country, when the app knows no place at all. */
export const COUNTRY: MapView = {
  latitude: -14,
  longitude: -52,
  latitudeDelta: 40,
  longitudeDelta: 40,
};

export const viewAround = ({ lat, lng }: Point): MapView => ({
  latitude: lat,
  longitude: lng,
  latitudeDelta: CLOSE,
  longitudeDelta: CLOSE,
});

/** Shows all of these places. */
export function viewOf(points: readonly Point[]): MapView {
  if (points.length === 0) return COUNTRY;
  const lats = points.map(({ lat }) => lat);
  const lngs = points.map(({ lng }) => lng);
  const [south, north] = [Math.min(...lats), Math.max(...lats)];
  const [west, east] = [Math.min(...lngs), Math.max(...lngs)];
  return {
    latitude: (south + north) / 2,
    longitude: (west + east) / 2,
    latitudeDelta: Math.max(CLOSE, (north - south) * MARGIN),
    longitudeDelta: Math.max(CLOSE, (east - west) * MARGIN),
  };
}

/** How many metres one dp covers. */
export const metresPerDp = (view: MapView, height: number): number =>
  (view.latitudeDelta * DEGREE_M) / height;

/** The true size of a region on the ground, or `least` dp across, whichever is larger. */
export const regionRadius = (metres: number, least: number): number =>
  Math.max(REGION_RADIUS_M, (least / 2) * metres);

/** The southern edge of a circle, where its name goes: nothing may mark the centre. */
export const below = ({ lat, lng }: Point, radius: number): Point => ({
  lat: lat - radius / DEGREE_M,
  lng,
});

/** Everybody whose circle was touched. Circles overlap, so it can be more than one. */
export const touched = <T extends { point: Point }>(
  at: Point,
  regions: readonly T[],
  radius: number,
): T[] => regions.filter(({ point }) => distanceBetween(at, point) <= radius);
