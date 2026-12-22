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

/**
 * The phone's token of the last attempt. Reading a token announces it, so after a failure the
 * announcement must not count as news, or it would try again without a pause.
 */
let tried: string | null = null;

/** The member is leaving: nothing registers this phone again until the next session. */
let closed = false;

const MARK = 'push-registered.v1';
const REGISTERED = '1';
/** Somebody left, and the phone could not turn their pushes off yet. */
const LEAVING = 'leaving';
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

/**
 * With each Expo token the SDK turns on its own renewal, which writes the phone's token to storage
 * and registers the phone again at every start, also after a sign-out. `registerDevice` renews.
 */
const stopSdkRenewal = () =>
  Notifications.setAutoServerRegistrationEnabledAsync(false).catch(() => undefined);

async function readToken(projectId: string, rolled?: Notifications.DevicePushToken) {
  const devicePushToken = rolled ?? (await patiently(Notifications.getDevicePushTokenAsync()));
  const native = nativeText(devicePushToken);
  tried = native;
  // On the call itself: one that answers after our patience turns the renewal on too.
  const asked = Notifications.getExpoPushTokenAsync({ projectId, devicePushToken });
  const { data: token } = await patiently(asked.finally(stopSdkRenewal));
  return { token, native };
}

const mayRegister = () => !closed && useSessionStore.getState().status === 'approved';

/**
 * Sends the token of this phone to the API, once per session and again when it changed. Quiet: a
 * failure is tried again at the next start, when the app returns or when it is online again.
 * `rolled` is the new token of the phone's push service.
 */
export function registerDevice(rolled?: Notifications.DevicePushToken): Promise<void> {
  return enqueue(async () => {
    const projectId = getEnv().eas?.projectId;
    if (projectId === undefined || !mayRegister()) return;
    if (rolled ? nativeText(rolled) === tried : registered !== null) return;
    // Android reports a token without permission too. Nobody agreed to pushes then.
    if ((await Notifications.getPermissionsAsync()).status !== 'granted') return;
    // Gone with a new one, also when this attempt fails: then the next one has to try again.
    registered = null;
    const leaving = await isLeaving();
    if (leaving) await clearShown();
    const device = await readToken(projectId, rolled);
    if (!mayRegister()) return;
    // Before the call: its answer may get lost. Until it arrives, pushes may still be for whoever
    // left.
    if (!leaving) await AsyncStorage.setItem(MARK, REGISTERED);
    await sendDevice({
      expo_push_token: device.token,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
    });
    await AsyncStorage.setItem(MARK, REGISTERED);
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
    // Still on the account of whoever was here before: only the phone can end that now.
    if (!(await isLeaving())) await AsyncStorage.removeItem(MARK);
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
    await Promise.all([clearShown(), setIconBadge(0)]);
    await stopSdkRenewal();
    if ((await AsyncStorage.getItem(MARK)) === null) return;
    await AsyncStorage.setItem(MARK, LEAVING);
    await turnOff();
  }).catch(() => undefined);
}

const clearShown = () => Notifications.dismissAllNotificationsAsync().catch(() => undefined);

async function turnOff(): Promise<void> {
  // What arrived since they left.
  await clearShown();
  await patiently(Notifications.unregisterForNotificationsAsync());
  await AsyncStorage.removeItem(MARK);
}

/** Pushes that arrive now are for somebody who left. */
export const isLeaving = async (): Promise<boolean> =>
  (await AsyncStorage.getItem(MARK).catch(() => null)) === LEAVING;

/**
 * For when the app returns, gets a connection, or somebody else signs in: does whatever failed
 * before. An approved member takes the token over; anybody else waits without the pushes of the
 * last one.
 */
export async function catchUpDevice(): Promise<void> {
  if (mayRegister()) return registerDevice();
  return enqueue(async () => {
    if (await isLeaving()) await turnOff();
  }).catch(() => undefined);
}

/**
 * The number on the icon of the app. Android launchers mark waiting notifications themselves, and
 * there the SDK takes 0 as "remove every notification" and leaves an old number standing.
 */
export async function setIconBadge(count: number): Promise<void> {
  if (Platform.OS !== 'ios') return;
  await Notifications.setBadgeCountAsync(count).catch(() => undefined);
}
