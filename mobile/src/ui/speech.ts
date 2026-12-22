import type { TFunction } from 'i18next';

import { formatTime, speakTime } from '@/lib/format';

import type { Direction } from './draw/car';

export type UiT = TFunction<'ui'>;

/** When a ride leaves: a time, or after the event for the way home. */
export type Departure = Date | 'after_event';

export const departureText = (t: UiT, departure: Departure) =>
  departure === 'after_event'
    ? t('ride.afterEvent')
    : t('ride.leaves', { time: formatTime(departure) });

const spokenDeparture = (t: UiT, departure: Departure) =>
  departure === 'after_event'
    ? t('ride.spokenAfterEvent')
    : t('ride.spokenLeaves', { time: speakTime(departure) });

/** "a ~2 km de você" */
export const distanceText = (t: UiT, km: number) =>
  Math.round(km) < 1 ? t('ride.near') : t('ride.distance', { km: Math.round(km) });

/** "a cerca de 2 quilômetros de você": never "~", which nobody can listen to. */
export const spokenDistance = (t: UiT, km: number) =>
  t('ride.spokenDistance', { count: Math.max(0, Math.round(km)) });

export interface RideFacts {
  name: string;
  direction: Direction;
  departure: Departure;
  freeSeats: number;
  distanceKm?: number | null;
}

/** "Marcos, ida e volta, sai às 8 e 15, a cerca de 2 quilômetros de você, 4 lugares livres." */
export function speakRide(t: UiT, ride: RideFacts): string {
  const parts = [
    ride.name,
    t(`directionSpoken.${ride.direction}`),
    spokenDeparture(t, ride.departure),
    ...(ride.distanceKm == null ? [] : [spokenDistance(t, ride.distanceKm)]),
    t('ride.spokenSeats', { count: ride.freeSeats }),
  ];
  return `${parts.join(', ')}.`;
}

export interface CarFacts {
  /** Null: the car is yours. */
  driver: string | null;
  direction: Direction;
  offered: number;
  taken: number;
  /** Seats taken by you, as a rider. */
  yours: number;
}

export function speakCar(t: UiT, { driver, direction, offered, taken, yours }: CarFacts): string {
  const way = t(`directionSpoken.${direction}`);
  if (driver === null) {
    const seats = taken === 0 ? t('free', { count: offered }) : t('car.taken', { taken, offered });
    return t('car.yours', { direction: way, seats });
  }
  const seats = t('free', { count: Math.max(0, offered - taken) });
  if (yours === 0) return t('car.theirs', { name: driver, direction: way, seats });
  return t('car.theirsWithYou', {
    name: driver,
    direction: way,
    yours: t('car.yourSeat', { count: yours }),
    seats,
  });
}
