/** A position on the map. An exact one lives in memory only (ADR 0005). */
export interface Point {
  lat: number;
  lng: number;
}

/** What others see of a place: a region about this wide, never the place itself. */
const CELL_M = 500;
export const REGION_RADIUS_M = CELL_M / 2;

const EARTH_RADIUS_M = 6_371_008.8;
export const DEGREE_M = (Math.PI * EARTH_RADIUS_M) / 180;
const ROWS = Math.round((180 * DEGREE_M) / CELL_M);
const ROW_HEIGHT = 180 / ROWS;

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const rounded = (degrees: number) => Number(degrees.toFixed(6));

/**
 * The centre of the region that others will see for this place. The same grid as the API
 * (`area_of` in `caronas/privacy.py`), only to show it before saving: afterwards the app uses
 * what the API answers.
 */
export function areaOf({ lat, lng }: Point): Point {
  const row = Math.min(Math.floor((lat + 90) / ROW_HEIGHT), ROWS - 1);
  const rowLat = (row + 0.5) * ROW_HEIGHT - 90;
  const columns = Math.max(1, Math.round((360 * DEGREE_M * Math.cos(radians(rowLat))) / CELL_M));
  const width = 360 / columns;
  const column = Math.floor((lng + 180) / width) % columns;
  return { lat: rounded(rowLat), lng: rounded((column + 0.5) * width - 180) };
}

/** Along the surface of the earth, in metres. */
export function distanceBetween(one: Point, other: Point): number {
  const h =
    Math.sin(radians(other.lat - one.lat) / 2) ** 2 +
    Math.cos(radians(one.lat)) *
      Math.cos(radians(other.lat)) *
      Math.sin(radians(other.lng - one.lng) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(Math.min(1, h)));
}
