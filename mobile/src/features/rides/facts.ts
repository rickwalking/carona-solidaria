import { useTranslation } from 'react-i18next';

import type { Direction } from '@/api/generated/model';
import { formatDate, formatTime } from '@/lib/format';
import type { CachedEvent } from '@/lib/query/persistence';
import type { Departure } from '@/ui';

/** "Domingo, 10 de jan. · 9h" */
export function useWhen(event: Pick<CachedEvent, 'starts_at'>): string {
  const { t } = useTranslation('rides');
  const start = new Date(event.starts_at);
  return t('when', { date: formatDate(start), time: formatTime(start) });
}

export function useLeaves() {
  const { t } = useTranslation('ui');
  return (departure: Departure): string =>
    departure === 'after_event'
      ? t('ride.afterEvent')
      : t('ride.leaves', { time: formatTime(departure) });
}

/** "a ~2 km de você" */
export function useDistance() {
  const { t } = useTranslation('ui');
  return (km: number): string =>
    Math.round(km) < 1 ? t('ride.near') : t('ride.distance', { km: Math.round(km) });
}

/** The way, when it leaves and how far away it starts, one fact a line. */
export function useFacts() {
  const { t } = useTranslation('ui');
  const leaves = useLeaves();
  const distance = useDistance();
  return (direction: Direction, departure: Departure, km?: number): string[] => [
    t(`direction.${direction}`),
    leaves(departure),
    ...(km === undefined ? [] : [distance(km)]),
  ];
}
