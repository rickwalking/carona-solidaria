import { useIsRestoring, useQueryClient } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { getGetInboxQueryKey } from '@/api/generated/endpoints/notifications/notifications';
import { ApiProblem, loadProblemKey, problemMessageKey } from '@/api/problem';
import { useEvents, useMyRides, usePullToRefresh } from '@/features/events';
import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import { openLink, parseLink } from '@/lib/linking';
import { saveAnswers, turnOnNotifications, usePushDenied, usePushStore } from '@/lib/notifications';
import { oldestUpdate, useOnline } from '@/lib/query/online';
import {
  AppText,
  EmptyState,
  ErrorText,
  LineAction,
  Loading,
  Message,
  OfflineMessage,
  OnlineLineAction,
  Screen,
} from '@/ui';

import { NoticeRow } from './notice-row';
import { noticeText } from './notice-text';
import { useInbox, useMarkRead } from './queries';

/** S-50 */
export function InboxScreen() {
  const { t } = useTranslation('inbox');
  const client = useQueryClient();
  const inbox = useInbox();
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = inbox;
  const refreshControl = usePullToRefresh([inbox]);
  const online = useOnline();

  // The tab bar keeps the query in use, so opening the tab would not load it again by itself.
  useFocusEffect(
    useCallback(() => {
      void client.refetchQueries({ queryKey: getGetInboxQueryKey(), type: 'active', stale: true });
    }, [client]),
  );

  // The reader reached the end when this many pages were there. Remembered, because the list may be
  // loading just then, and at the end no more scrolling follows.
  const [endOf, setEndOf] = useState(0);
  const loaded = inbox.data?.pages.length ?? 0;
  // After an error the reader decides, or it would ask again and again.
  const ready = online && hasNextPage && !isFetching && !isFetchNextPageError;
  useEffect(() => {
    if (ready && loaded > 0 && endOf === loaded) void fetchNextPage();
  }, [ready, endOf, loaded, fetchNextPage]);
  return (
    <Screen
      title={t('title')}
      refreshControl={refreshControl}
      onEndNear={() => setEndOf(loaded)}
      message={
        <>
          <NotificationsOff />
          {inbox.data && <StaleMessage />}
        </>
      }
      content={inbox.data ? <Notices /> : <NothingYet />}
    />
  );
}

/** Without approval the session moves the member to another screen, so nothing is said here. */
const shown = (error: Error | null) =>
  error instanceof ApiProblem && error.type === 'member-not-approved' ? null : error;

function NothingYet() {
  const { t } = useTranslation(['inbox', 'errors', 'ui']);
  const inbox = useInbox();
  const online = useOnline();
  // What the device kept may still arrive.
  const restoring = useIsRestoring();
  const retry = () => void inbox.refetch();
  if (!online && !restoring) {
    return <OfflineMessage updatedAt={null} emptyText={t('inbox:offlineEmpty')} onRetry={retry} />;
  }
  const error = shown(inbox.error);
  if (error === null) return <Loading />;
  return (
    <View>
      <ErrorText>{t(loadProblemKey(error))}</ErrorText>
      <LineAction label={t('ui:retry')} onPress={retry} />
    </View>
  );
}

/** Above notices that may be old. A next page that failed is said at the end of the list. */
function StaleMessage() {
  const { t } = useTranslation(['errors']);
  const inbox = useInbox();
  const online = useOnline();
  if (!online) return <OfflineMessage updatedAt={oldestUpdate([inbox])} />;
  const error = inbox.isFetchNextPageError ? null : shown(inbox.error);
  if (error === null) return null;
  return (
    <Message kind="error" onRetry={() => void inbox.refetch()}>
      {t(loadProblemKey(error))}
    </Message>
  );
}

/** The member said no to the system: everything is still here. */
function NotificationsOff() {
  const { t } = useTranslation('inbox');
  const denied = usePushDenied();
  const closed = usePushStore(({ answers }) => answers === null || answers.offNoticeClosed);
  if (!denied || closed) return null;
  return (
    <View>
      <Message>{t('off.text')}</Message>
      <LineAction label={t('off.turnOn')} onPress={() => void turnOnNotifications()} />
      <LineAction
        quiet
        label={t('off.close')}
        onPress={() => void saveAnswers({ offNoticeClosed: true })}
      />
    </View>
  );
}

function Notices() {
  const { t } = useTranslation(['inbox', 'errors', 'ui']);
  const config = useConfigStore((state) => state.config);
  const inbox = useInbox();
  const events = useEvents().data?.items ?? [];
  const rides = useMyRides().data?.items ?? [];
  const markRead = useMarkRead();
  const [marking, setMarking] = useState(false);
  const [markError, setMarkError] = useState<unknown>(null);

  const devotional = devotionalFor(config, 'empty_state');
  const pages = inbox.data?.pages ?? [];
  const notices = pages.flatMap(({ items }) => items);
  const unread = pages[0]?.unread_count ?? 0;
  const markAll = async () => {
    setMarking(true);
    setMarkError(null);
    await markRead({ all: true }).catch(setMarkError);
    setMarking(false);
  };

  if (notices.length === 0 && !inbox.hasNextPage) {
    return <EmptyState devotional={devotional}>{t('inbox:empty')}</EmptyState>;
  }
  return (
    <>
      {(unread > 0 || marking || markError !== null) && (
        <OnlineLineAction
          label={t('inbox:markAll')}
          busy={marking}
          error={markError === null ? null : t(problemMessageKey(markError))}
          onPress={() => void markAll()}
        />
      )}
      <View>
        {notices.map((notice, index) => (
          <NoticeRow
            key={notice.id}
            notice={notice}
            text={noticeText(t, notice, { events, rides })}
            line={index < notices.length - 1}
            // The one place that opens links also marks the notice as read.
            onPress={() => openLink(parseLink(notice), notice.read_at === null ? notice.id : null)}
          />
        ))}
      </View>
      {inbox.isFetchingNextPage && <Loading />}
      {inbox.isFetchNextPageError && (
        <View>
          <ErrorText>{t(loadProblemKey(inbox.error))}</ErrorText>
          <OnlineLineAction label={t('ui:retry')} onPress={() => void inbox.fetchNextPage()} />
        </View>
      )}
      {!inbox.hasNextPage && <AppText>{t('inbox:end')}</AppText>}
    </>
  );
}
