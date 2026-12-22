import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { allPages } from '@/api/all-pages';
import type { ErrorType } from '@/api/client';
import { getListMyBlocksQueryKey, listMyBlocks, unblockMember } from '@/api/generated/endpoints';
import type { BlockPage, BlockRead, Problem } from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import { DataMessage, NothingYet, usePullToRefresh } from '@/features/events';
import { ConfirmAction, useRideAction } from '@/features/rides';
import { formatFullDate } from '@/lib/format';
import { forgetBlocked } from '@/lib/query/blocked';
import { BLOCKS_POLICY } from '@/lib/query/client';
import { AppText, EmptyState, Message, Rule, Screen, space } from '@/ui';

const KEY = getListMyBlocksQueryKey();

/** S-62. In memory only: names of people whom the member blocked are not for the storage. */
export function BlockedPeopleScreen() {
  const { t } = useTranslation('safety');
  const router = useRouter();
  const query = useQuery<BlockPage, ErrorType<Problem>>({
    queryKey: KEY,
    queryFn: ({ signal }) => allPages((page) => listMyBlocks(page, { signal })),
    ...BLOCKS_POLICY,
  });
  const refreshControl = usePullToRefresh([query]);
  const [unblocked, setUnblocked] = useState(0);
  const people = query.data?.items;
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/profile'));
  return (
    <Screen
      title={t('blocked.title')}
      onBack={onBack}
      refreshControl={refreshControl}
      message={
        <>
          {people && <DataMessage events={query} />}
          {unblocked > 0 && (
            <Message key={unblocked} kind="success">
              {t('blocked.done')}
            </Message>
          )}
        </>
      }
      content={
        people === undefined ? (
          <NothingYet query={query} offlineText={t('blocked.offline')} />
        ) : people.length === 0 ? (
          <EmptyState>{t('blocked.empty')}</EmptyState>
        ) : (
          people.map((person) => (
            <Person
              key={person.member_id}
              person={person}
              onUnblocked={() => setUnblocked((times) => times + 1)}
            />
          ))
        )
      }
    />
  );
}

function Person({ person, onUnblocked }: { person: BlockRead; onUnblocked: () => void }) {
  const { t } = useTranslation(['safety', 'errors']);
  const client = useQueryClient();
  const { member_id: id, first_name, blocked_at } = person;
  const name = first_name ?? t('safety:blocked.deleted');
  const { run, busy, error } = useRideAction(
    (_: void, request) => unblockMember(id, request),
    () => {
      forgetBlocked(client, first_name);
      client.setQueryData<BlockPage>(
        KEY,
        (old) => old && { ...old, items: old.items.filter((one) => one.member_id !== id) },
      );
      void client.invalidateQueries({ queryKey: KEY });
      onUnblocked();
    },
  );
  return (
    <View style={styles.person}>
      <View accessible>
        <AppText variant="strong">{name}</AppText>
        <AppText>
          {t('safety:blocked.since', { date: formatFullDate(new Date(blocked_at)) })}
        </AppText>
      </View>
      <ConfirmAction
        label={t('safety:blocked.unblock')}
        keepLabel={t('safety:blocked.keep')}
        about={name}
        consequence={t('safety:blocked.consequence')}
        busy={busy}
        error={error && t(problemMessageKey(error))}
        onConfirm={() => void run()}
      />
      <Rule seed={id} />
    </View>
  );
}

const styles = StyleSheet.create({ person: { gap: space.m } });
