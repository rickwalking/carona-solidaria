import {
  onlineManager,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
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
import { useSessionStore } from '@/lib/session/store';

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

/** Undoes `withRead` of that moment. */
function withUnread(inbox: Inbox, now: string, count: number): Inbox {
  const pages = inbox.pages.map((page) => ({
    ...page,
    items: page.items.map((item) => (item.read_at === now ? { ...item, read_at: null } : item)),
  }));
  return withCount({ ...inbox, pages }, () => count);
}

const withCount = (inbox: Inbox, count: (old: number) => number): Inbox => ({
  ...inbox,
  pages: inbox.pages.map((page) => ({ ...page, unread_count: count(page.unread_count) })),
});

/**
 * Shown at once, and taken back when the API did not get it. Rejects then. Without a connection it
 * does nothing, because nothing could take it back.
 */
export function useMarkRead(): (what: InboxRead) => Promise<void> {
  const client = useQueryClient();
  const { submit } = useIdempotentMutation(markInboxRead);
  return useCallback(
    async (what) => {
      if (!onlineManager.isOnline()) return;
      const { memberId } = useSessionStore.getState();
      const now = new Date().toISOString();
      const before = client.getQueryData<Inbox>(KEY)?.pages[0]?.unread_count;
      // An answer that is on its way does not know about this yet.
      const loading = client.isFetching({ queryKey: KEY }) > 0;
      if (before !== undefined && loading) await client.cancelQueries({ queryKey: KEY });
      const update = (change: (inbox: Inbox) => Inbox) =>
        client.setQueryData<Inbox>(KEY, (old) => old && change(old));
      update((inbox) => withRead(inbox, what, now));
      try {
        const { unread_count } = await submit(what);
        // Somebody else is here now.
        if (useSessionStore.getState().memberId !== memberId) return;
        // Marked again: the list may have been loaded from before the call.
        update((inbox) => withCount(withRead(inbox, what, now), () => unread_count));
        // "All" is everything the API had, which can be more or less than what is shown.
        if (loading || what.all) void client.invalidateQueries({ queryKey: KEY });
      } catch (error) {
        if (useSessionStore.getState().memberId === memberId && before !== undefined) {
          update((inbox) => withUnread(inbox, now, before));
        }
        void client.invalidateQueries({ queryKey: KEY });
        throw error;
      }
    },
    [client, submit],
  );
}
