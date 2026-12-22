import { useIsRestoring } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, RefreshControl, View } from 'react-native';

import { ApiProblem, loadProblemKey } from '@/api/problem';
import { formatTime } from '@/lib/format';
import { oldestUpdate, useOnline } from '@/lib/query/online';
import { AppText, ErrorText, LineAction, Loading, Message, OfflineMessage, useTheme } from '@/ui';

interface LoadedQuery {
  data: unknown;
  dataUpdatedAt: number;
  error: Error | null;
  errorUpdatedAt: number;
  /** Of the last attempt. It stays after another query brought newer data. */
  failureReason: Error | null;
  fetchStatus: 'fetching' | 'paused' | 'idle';
  refetch: () => Promise<{ error: Error | null }>;
}

/** Without approval the session moves the member to another screen, so nothing is said here. */
const shown = (error: Error | null) =>
  error instanceof ApiProblem && error.type === 'member-not-approved' ? null : error;

/** Why the last load failed. Null once there is newer data, whichever query brought it. */
const failureOf = ({ error, errorUpdatedAt, dataUpdatedAt, failureReason }: LoadedQuery) =>
  shown(error ?? (errorUpdatedAt > dataUpdatedAt ? failureReason : null));

/** Also while it is tried again, which can take most of a minute. */
export const isUnreachable = (query: LoadedQuery): boolean =>
  failureOf(query) !== null || (query.fetchStatus === 'fetching' && query.failureReason !== null);

interface NothingYetProps {
  query: LoadedQuery;
  what?: 'events' | 'rides';
  /** What will appear once there is a connection. */
  offlineText?: string;
}

/** In place of the content while there is nothing to show. */
export function NothingYet({ query, what = 'events', offlineText }: NothingYetProps) {
  const { t } = useTranslation(['events', 'errors', 'ui']);
  const online = useOnline();
  // What the device kept may still arrive.
  const restoring = useIsRestoring();
  const retry = () => void query.refetch();
  if (!online && !restoring) {
    return (
      <OfflineMessage
        updatedAt={null}
        emptyText={offlineText ?? t('events:offline.empty')}
        onRetry={retry}
      />
    );
  }
  const error = shown(query.error);
  if (error === null) return <Loading what={what} />;
  return (
    <View>
      <ErrorText>{t(loadProblemKey(error))}</ErrorText>
      <LineAction label={t('ui:retry')} onPress={retry} />
    </View>
  );
}

interface DataMessageProps {
  events: LoadedQuery;
  /** Undefined when my rides do not matter on the screen. */
  rides?: LoadedQuery | undefined;
  /** Rides of events that ended. Said only when loading them fails: they are not kept offline. */
  past?: LoadedQuery | undefined;
}

/** Above content that is shown: how old it is, or that a part of it could not be loaded. */
export function DataMessage({ events, rides, past }: DataMessageProps) {
  const { t } = useTranslation(['events', 'errors']);
  const online = useOnline();
  const queries = rides ? [events, rides] : [events];
  if (!online) {
    return (
      <>
        <OfflineMessage updatedAt={oldestUpdate(queries)} />
        {/* Without this it would look as if there were none. */}
        {rides && rides.data === undefined && <AppText>{t('events:offline.rides')}</AppText>}
      </>
    );
  }
  const failed = [...queries, ...(past ? [past] : [])].filter((query) => failureOf(query) !== null);
  const [first] = failed;
  const text = first && t(loadProblemKey(failureOf(first)));
  const retry = async () => {
    const results = await Promise.all(failed.map(({ refetch }) => refetch()));
    // The sentence stays as it was, so nothing else would tell a screen reader.
    if (text && results.some(({ error }) => error !== null)) {
      AccessibilityInfo.announceForAccessibility(text);
    }
  };
  return (
    <>
      {text && (
        <Message kind="error" onRetry={() => void retry()}>
          {text}
        </Message>
      )}
      {isUnreachable(events) && (
        <AppText>
          {t('events:shownFrom', { time: formatTime(new Date(events.dataUpdatedAt)) })}
        </AppText>
      )}
    </>
  );
}

/** The system's pull to refresh. */
export function usePullToRefresh(queries: readonly LoadedQuery[]) {
  const { colors } = useTheme();
  const online = useOnline();
  const [pulled, setPulled] = useState(false);
  const refresh = async () => {
    // Offline it would turn until there is a connection.
    if (!online) return;
    setPulled(true);
    await Promise.allSettled(queries.map(({ refetch }) => refetch()));
    setPulled(false);
  };
  return (
    <RefreshControl
      refreshing={pulled && online}
      onRefresh={() => void refresh()}
      tintColor={colors.text}
      colors={[colors.text]}
      progressBackgroundColor={colors.page}
    />
  );
}
