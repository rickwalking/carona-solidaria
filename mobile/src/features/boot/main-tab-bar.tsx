import type { Tabs } from 'expo-router';
import { useMemo, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';

import { useNow } from '@/features/events';
import { useMyLocation } from '@/features/home-area';
import { useUnreadCount } from '@/features/inbox';
import { useToAnswer } from '@/features/rides';
import { usePushDenied } from '@/lib/notifications';
import { useSessionStore } from '@/lib/session/store';
import { TabBar, tileOfMember, type TabItem } from '@/ui';

type TabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];

/** The four root screens, with what waits for the member on each. */
export function MainTabBar({ state, emitter, navigateToTab, insets }: TabBarProps) {
  const { t } = useTranslation(['events', 'rides', 'inbox', 'profile']);
  const memberId = useSessionStore((session) => session.memberId);
  const unread = useUnreadCount() ?? 0;
  const toAnswer = useToAnswer(useNow());
  const pushDenied = usePushDenied();
  // What is missing in the profile, in words. Each cause is one more entry here.
  const noRegion = useMyLocation().data?.area_point === null;
  const profileNotes = [
    noRegion && t('profile:tabNotes.region'),
    pushDenied && t('profile:tabNotes.notifications'),
  ]
    .filter((note) => note !== false)
    .join(', ');
  const items = useMemo<TabItem[]>(
    () => [
      { key: 'events/index', label: t('events:tab'), figure: 'events' },
      {
        key: 'my-rides/index',
        label: t('rides:tab'),
        figure: 'rides',
        badge: toAnswer,
        badgeLabel: t('rides:toAnswer', { count: toAnswer }),
      },
      {
        key: 'inbox/index',
        label: t('inbox:tab'),
        figure: 'inbox',
        badge: unread,
        badgeLabel: t('inbox:unread', { count: unread }),
      },
      {
        key: 'profile/index',
        label: t('profile:tab'),
        figure: 'profile',
        badge: profileNotes === '' ? 0 : 'mark',
        badgeLabel: profileNotes,
      },
    ],
    [t, toAnswer, unread, profileNotes],
  );

  const select = (name: string) => {
    const route = state.routes.find((candidate) => candidate.name === name);
    if (!route) return;
    const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
    const open = route.key === state.routes[state.index]?.key;
    if (!open && !event.defaultPrevented) navigateToTab(route.key);
  };

  return (
    <TabBar
      items={items}
      selected={state.routes[state.index]?.name ?? ''}
      onSelect={select}
      you={memberId === null ? null : tileOfMember(memberId)}
      bottomInset={insets.bottom}
    />
  );
}
