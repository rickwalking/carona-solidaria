import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import {
  registerDevice as sendDevice,
  unregisterDevice,
} from '@/api/generated/endpoints/notifications/notifications';
import { getEnv } from '@/lib/config/env';
import { useSessionStore } from '@/lib/session/store';

/**
 * The push token of this phone. It is a personal identifier: it lives in this module's memory,
 * goes to our API in a body, and nowhere else. The device only stores that there is one.
 */
let registered: { token: string; native: string } | null = null;

/** The member is leaving: nothing registers this phone again until the next session. */
let closed = false;

const MARK = 'push-registered.v1';
/** The SDK asks Expo's server and the phone's push service without a limit of its own. */
const SDK_PATIENCE_MS = 10_000;

/** One change after the other: a late registration never follows the removal. */
let queue: Promise<unknown> = Promise.resolve();
function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

function patiently<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The push service did not answer')), SDK_PATIENCE_MS);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

const nativeText = ({ data }: Notifications.DevicePushToken) => JSON.stringify(data);

async function readToken(projectId: string) {
  const devicePushToken = await patiently(Notifications.getDevicePushTokenAsync());
  const { data: token } = await patiently(
    Notifications.getExpoPushTokenAsync({ projectId, devicePushToken }),
  );
  return { token, native: nativeText(devicePushToken) };
}

const mayRegister = () => !closed && useSessionStore.getState().status === 'approved';

/**
 * Sends the token of this phone to the API, once per session and again when it changed. Quiet: a
 * failure is tried again at the next start, when the app returns or when it is online again.
 * `rolled` is the new token of the phone's push service. Reading a token announces it too, so one
 * that is already registered is left alone.
 */
export function registerDevice(rolled?: Notifications.DevicePushToken): Promise<void> {
  return enqueue(async () => {
    const projectId = getEnv().eas?.projectId;
    if (projectId === undefined || !mayRegister()) return;
    if (registered !== null && (!rolled || nativeText(rolled) === registered.native)) return;
    // Android reports a token without permission too. Nobody agreed to pushes then.
    if ((await Notifications.getPermissionsAsync()).status !== 'granted') return;
    const device = await readToken(projectId);
    if (!mayRegister()) return;
    // Before the call: its answer may get lost.
    await AsyncStorage.setItem(MARK, '1');
    await sendDevice({
      expo_push_token: device.token,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
    });
    registered = device;
  }).catch(() => undefined);
}

/** A member was approved, or an approved one came back: the token goes to this account. */
export function openDevice(): Promise<void> {
  closed = false;
  registered = null;
  return registerDevice();
}

/**
 * Takes this phone off the account while the session is still valid. Rejects when the API could
 * not be told; `forgetDevice` then does what the phone can do alone.
 */
export function removeDevice(): Promise<void> {
  closed = true;
  const { memberId } = useSessionStore.getState();
  return enqueue(async () => {
    const projectId = getEnv().eas?.projectId;
    if (projectId === undefined || (await AsyncStorage.getItem(MARK)) === null) return;
    const { token } = registered ?? (await readToken(projectId));
    // It took too long and the session ended: this is no longer our account.
    if (useSessionStore.getState().memberId !== memberId) return;
    await unregisterDevice({ expo_push_token: token });
    registered = null;
    await AsyncStorage.removeItem(MARK);
  });
}

/**
 * Nobody is signed in. Clears what the last member left on the phone, and if the API may still
 * push to it, turns the token off here. That works without a session; when it fails, the next
 * start tries again.
 */
export function forgetDevice(): Promise<void> {
  closed = true;
  registered = null;
  return enqueue(async () => {
    await Promise.allSettled([
      Notifications.dismissAllNotificationsAsync(),
      Notifications.setBadgeCountAsync(0),
    ]);
    if ((await AsyncStorage.getItem(MARK)) === null) return;
    // The SDK would register the phone with Expo again at the next start.
    await Notifications.setAutoServerRegistrationEnabledAsync(false);
    await patiently(Notifications.unregisterForNotificationsAsync());
    await AsyncStorage.removeItem(MARK);
  }).catch(() => undefined);
}

/** The number on the icon of the app. Not every Android launcher shows one. */
export async function setIconBadge(count: number): Promise<void> {
  await Notifications.setBadgeCountAsync(count).catch(() => undefined);
}
