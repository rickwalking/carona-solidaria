import * as Location from 'expo-location';

import type { Point } from './geo';

const PATIENCE_MS = 10_000;

export type Located =
  /** `approximate`: the member shares only a rough position with the app. */
  | { kind: 'found'; point: Point; approximate: boolean }
  /** `blocked`: the phone will not ask again, only its settings help. */
  | { kind: 'denied'; blocked: boolean }
  | { kind: 'unavailable' };

/** The phone would ask now, so the member first reads why (S-80). */
export async function willAskForPermission(): Promise<boolean> {
  const { granted, canAskAgain } = await Location.getForegroundPermissionsAsync();
  return !granted && canAskAgain;
}

/**
 * Where the phone is, once. Nothing is followed, kept or logged, and an error of the phone is
 * not passed on, because its text could name a place.
 */
export async function locateOnce(): Promise<Located> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) return { kind: 'denied', blocked: !permission.canAskAgain };
    const patience = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), PATIENCE_MS);
    });
    const position = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      patience,
    ]);
    if (position === null) return { kind: 'unavailable' };
    const { latitude, longitude } = position.coords;
    return {
      kind: 'found',
      point: { lat: latitude, lng: longitude },
      approximate:
        permission.ios?.accuracy === 'reduced' || permission.android?.accuracy === 'coarse',
    };
  } catch {
    return { kind: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
