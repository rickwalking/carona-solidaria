import { onlineManager } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { z } from 'zod';

import {
  getGetBookingQueryKey,
  getListMyRidesQueryKey,
} from '@/api/generated/endpoints/caronas/caronas';
import {
  getGetEventQueryKey,
  getListEventsQueryKey,
} from '@/api/generated/endpoints/events/events';
import { getGetInboxQueryKey } from '@/api/generated/endpoints/notifications/notifications';
import { i18n } from '@/i18n';
import { openLink, parseLink } from '@/lib/linking';
import { queryClient } from '@/lib/query/client';
import { requestSessionRevalidation, useSessionStore } from '@/lib/session/store';

import { forgetDevice, openDevice, registerDevice } from './device';
import { readPushPermission } from './permission';
import { loadAnswers } from './state';

const noticeSchema = z.object({ inbox_id: z.uuid() });

/** The ids are fixed: the API names one of them in every push (CS-009). */
async function createChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Promise.all([
    Notifications.setNotificationChannelAsync('caronas', {
      name: i18n.t('notifications:channels.caronas'),
      importance: AndroidImportance.HIGH,
    }),
    Notifications.setNotificationChannelAsync('novidades', {
      name: i18n.t('notifications:channels.novidades'),
      importance: AndroidImportance.DEFAULT,
    }),
  ]);
}

/** What the push is about has changed, so what the app knows of it is old. */
function refresh(data: unknown): void {
  if (useSessionStore.getState().status !== 'approved') return;
  const target = parseLink(data);
  const keys: (readonly unknown[])[] = [getGetInboxQueryKey(), getListMyRidesQueryKey()];
  if (target?.ref_type === 'booking') keys.push(getGetBookingQueryKey(target.ref_id));
  if (target?.ref_type === 'event') {
    keys.push(getListEventsQueryKey(), getGetEventQueryKey(target.ref_id));
  }
  for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
  if (target?.ref_type === 'member_status') requestSessionRevalidation();
}

/** A cold start hands the same tap over twice: as the last one, and to the listener. */
let handled: string | null = null;

function openTapped({ notification }: Notifications.NotificationResponse): void {
  const { identifier, content } = notification.request;
  const tap = `${identifier}:${notification.date}`;
  if (tap === handled) return;
  handled = tap;
  const data: unknown = content.data;
  refresh(data);
  openLink(parseLink(data), noticeSchema.safeParse(data).data?.inbox_id ?? null);
  // The phone keeps it over a restart, where it would open again.
  Notifications.clearLastNotificationResponse();
}

/** Mounted once, around the navigator: a tap has to be caught before anybody is signed in. */
export function usePushNotifications(): void {
  const status = useSessionStore((state) => state.status);
  const signedOut = useSessionStore(
    (state) => state.status === 'anonymous' && !state.tokensPresent,
  );

  useEffect(() => {
    Notifications.setNotificationHandler({
      handleNotification: async () => {
        // Late, for somebody who just left.
        const show = useSessionStore.getState().status !== 'anonymous';
        return {
          shouldShowBanner: show,
          shouldShowList: show,
          shouldPlaySound: show,
          // The number is the unread count, which only the inbox knows.
          shouldSetBadge: false,
        };
      },
    });
    void createChannels().catch(() => undefined);
    void readPushPermission();
    void loadAnswers();
    const subscriptions = [
      Notifications.addNotificationReceivedListener(({ request }) => refresh(request.content.data)),
      Notifications.addNotificationResponseReceivedListener(openTapped),
      Notifications.addPushTokenListener((token) => void registerDevice(token)),
      AppState.addEventListener('change', (next) => {
        // The permission may have been given in the settings.
        if (next === 'active') void readPushPermission().then(() => registerDevice());
      }),
    ];
    const last = Notifications.getLastNotificationResponse();
    if (last) openTapped(last);
    const unsubscribe = onlineManager.subscribe((online) => {
      if (online) void registerDevice();
    });
    return () => {
      subscriptions.forEach((subscription) => subscription.remove());
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (status === 'approved') void openDevice();
  }, [status]);

  useEffect(() => {
    if (signedOut) void forgetDevice();
  }, [signedOut]);
}
