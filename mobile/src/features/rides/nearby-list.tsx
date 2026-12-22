import { useRouter } from 'expo-router';
import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import type { AreaPoint } from '@/api/generated/model';
import { ApiProblem, loadProblemKey } from '@/api/problem';
import { useMyLocation } from '@/features/home-area';
import { useOnline } from '@/lib/query/online';
import { AppText, ErrorText, Heading, LineAction, Loading, Signpost } from '@/ui';

import { HOME_AREA } from './routes';

interface NearbyListProps<T> {
  heading: string;
  /** What a connection would show. */
  offlineText: string;
  nearby: {
    data: { items: T[] } | undefined;
    error: Error | null;
    refetch: () => Promise<unknown>;
  };
  onClosed: () => void;
  children: (found: {
    items: readonly T[];
    /** My region, the centre of the search. */
    area: AreaPoint;
    /** Above the last results, which stay. */
    failure: ReactNode;
  }) => ReactNode;
}

const typeOf = (error: unknown) => (error instanceof ApiProblem ? error.type : null);

/** People around my region. Never stored, so only with a connection. */
export function NearbyList<T>({
  heading: title,
  offlineText,
  nearby,
  onClosed,
  children,
}: NearbyListProps<T>) {
  const { t } = useTranslation(['rides', 'errors', 'ui']);
  const router = useRouter();
  const online = useOnline();
  const location = useMyLocation();
  const area = location.data?.area_point ?? null;
  const problem = typeOf(nearby.error);
  useEffect(() => {
    // The event screen takes this part away then.
    if (problem === 'event-closed') onClosed();
  }, [problem, onClosed]);

  const heading = <Heading>{title}</Heading>;
  if (!online) {
    return (
      <>
        {heading}
        <AppText>{offlineText}</AppText>
      </>
    );
  }
  if ((location.data && area === null) || problem === 'location-required') {
    return (
      <>
        {heading}
        <AppText>{t('rides:nearby.needsArea')}</AppText>
        <Signpost label={t('rides:nearby.setArea')} onPress={() => router.push(HOME_AREA)} />
      </>
    );
  }
  const error = location.data ? nearby.error : location.error;
  // The API may know another region than this phone does: both are read again.
  const retry = async () => {
    const { data } = await location.refetch();
    if (data?.area_point) await nearby.refetch();
  };
  const failure = error && typeOf(error) !== 'member-not-approved' && (
    <View>
      <ErrorText>{t(loadProblemKey(error))}</ErrorText>
      {typeOf(error) !== 'nearby-limit' && (
        <LineAction label={t('ui:retry')} onPress={() => void retry()} />
      )}
    </View>
  );
  if (!nearby.data || area === null) {
    return (
      <>
        {heading}
        {failure || <Loading what="rides" />}
      </>
    );
  }
  return children({ items: nearby.data.items, area, failure });
}
