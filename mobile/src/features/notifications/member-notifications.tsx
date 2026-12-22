import { useRouter } from 'expo-router';
import { useEffect } from 'react';

import { useMarkRead, useUnreadCount } from '@/features/inbox';
import {
  hrefFor,
  INBOX,
  openAdminConsole,
  restorePendingLink,
  takePendingLink,
  usePendingLink,
} from '@/lib/linking';
import { setIconBadge, usePushStore } from '@/lib/notifications';

import { PushPrompt } from './push-prompt';

/**
 * Next to the screens of an approved member, so behind the session gate: opens the link that
 * waited, keeps the number on the icon of the app, and shows S-81.
 */
export function MemberNotifications() {
  useWaitingLink();
  useIconBadge();
  return <PushPrompt />;
}

function useWaitingLink(): void {
  const router = useRouter();
  const markRead = useMarkRead();
  const waiting = usePendingLink(({ link }) => link);

  useEffect(() => {
    void restorePendingLink();
  }, []);

  useEffect(() => {
    if (waiting === null) return;
    const link = takePendingLink();
    if (link === null) return;
    const { target, noticeId } = link;
    if (target?.ref_type === 'admin') {
      void openAdminConsole().then((opened) => {
        if (!opened) router.navigate(INBOX);
      });
    } else {
      router.navigate(hrefFor(target));
    }
    // The list shows it as unread again when it failed.
    if (noticeId !== null) void markRead({ ids: [noticeId] }).catch(() => undefined);
  }, [waiting, router, markRead]);
}

function useIconBadge(): void {
  const unread = useUnreadCount();
  // The phone ignores the number until it has the permission.
  const permission = usePushStore((state) => state.permission);
  useEffect(() => {
    if (unread === undefined) return;
    void setIconBadge(unread);
  }, [unread, permission]);
}
