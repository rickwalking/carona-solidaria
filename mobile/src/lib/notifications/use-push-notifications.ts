import { onlineManager } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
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

import { catchUpDevice, forgetDevice, isLeaving, openDevice, registerDevice } from './device';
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
/** An opaque id of the notification. It outlives the session, so nobody else gets the old tap. */
const HANDLED = 'push-handled.v1';

const idOfTap = ({ notification }: Notifications.NotificationResponse) =>
  `${notification.request.identifier}:${notification.date}`;

/** Android can start the app again with a tap from days ago (from the list of recent apps). */
async function openStartingTap(response: Notifications.NotificationResponse): Promise<void> {
  const before = await AsyncStorage.getItem(HANDLED).catch(() => null);
  if (before !== idOfTap(response)) openTapped(response);
}

function openTapped(response: Notifications.NotificationResponse): void {
  const tap = idOfTap(response);
  if (tap === handled) return;
  handled = tap;
  void AsyncStorage.setItem(HANDLED, tap).catch(() => undefined);
  const data: unknown = response.notification.request.content.data;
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
        const show = useSessionStore.getState().status !== 'anonymous' && !(await isLeaving());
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
    const subscriptions = [
      Notifications.addNotificationReceivedListener(({ request }) => refresh(request.content.data)),
      Notifications.addNotificationResponseReceivedListener(openTapped),
      Notifications.addPushTokenListener((token) => void registerDevice(token)),
      AppState.addEventListener('change', (next) => {
        // The permission may have been given in the settings.
        if (next === 'active') void readPushPermission().then(catchUpDevice);
      }),
    ];
    const last = Notifications.getLastNotificationResponse();
    if (last) void openStartingTap(last);
    const unsubscribe = onlineManager.subscribe((online) => {
      if (online) void catchUpDevice();
    });
    return () => {
      subscriptions.forEach((subscription) => subscription.remove());
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (status === 'booting' || status === 'anonymous') return;
    void loadAnswers();
    void (status === 'approved' ? openDevice() : catchUpDevice());
  }, [status]);

  useEffect(() => {
    if (signedOut) void forgetDevice();
  }, [signedOut]);
}
