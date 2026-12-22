import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useCallback } from 'react';

import type { ErrorType } from '@/api/client';
import {
  getGetInboxQueryKey,
  getInbox,
  markInboxRead,
} from '@/api/generated/endpoints/notifications/notifications';
import type { InboxPage, InboxRead, Problem } from '@/api/generated/model';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { INBOX_POLICY } from '@/lib/query/client';

const KEY = getGetInboxQueryKey();
const PAGE_SIZE = 30;

type Inbox = InfiniteData<InboxPage, string | null>;

/** The newest first, page by page. The tab bar keeps the first page loaded for its count. */
export const useInbox = () =>
  useInfiniteQuery<InboxPage, ErrorType<Problem>, Inbox, typeof KEY, string | null>({
    queryKey: KEY,
    queryFn: ({ pageParam, signal }) =>
      getInbox({ limit: PAGE_SIZE, ...(pageParam !== null && { cursor: pageParam }) }, { signal }),
    initialPageParam: null,
    getNextPageParam: ({ next_cursor }) => next_cursor,
    ...INBOX_POLICY,
  });

/** Undefined until it is known. */
export const useUnreadCount = (): number | undefined => useInbox().data?.pages[0]?.unread_count;

function withRead(inbox: Inbox, { all, ids }: InboxRead, now: string): Inbox {
  let marked = 0;
  const pages = inbox.pages.map((page) => ({
    ...page,
    items: page.items.map((item) => {
      if (item.read_at !== null || !(all || ids?.includes(item.id))) return item;
      marked += 1;
      return { ...item, read_at: now };
    }),
  }));
  return withCount({ ...inbox, pages }, (count) => (all ? 0 : Math.max(0, count - marked)));
}

const withCount = (inbox: Inbox, count: (old: number) => number): Inbox => ({
  ...inbox,
  pages: inbox.pages.map((page) => ({ ...page, unread_count: count(page.unread_count) })),
});

/** Shown at once, and taken back when the API did not get it. Rejects then. */
export function useMarkRead(): (what: InboxRead) => Promise<void> {
  const client = useQueryClient();
  const { submit } = useIdempotentMutation(markInboxRead);
  return useCallback(
    async (what) => {
      const known = client.getQueryData<Inbox>(KEY) !== undefined;
      // An answer that is on its way does not know about this yet.
      const loading = client.isFetching({ queryKey: KEY }) > 0;
      if (known && loading) await client.cancelQueries({ queryKey: KEY });
      const update = (change: (inbox: Inbox) => Inbox) =>
        client.setQueryData<Inbox>(KEY, (old) => old && change(old));
      update((inbox) => withRead(inbox, what, new Date().toISOString()));
      try {
        const { unread_count } = await submit(what);
        update((inbox) => withCount(inbox, () => unread_count));
        if (loading) void client.invalidateQueries({ queryKey: KEY });
      } catch (error) {
        void client.invalidateQueries({ queryKey: KEY });
        throw error;
      }
    },
    [client, submit],
  );
}
