import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { http, HttpResponse } from 'msw';
import { Linking, Platform } from 'react-native';

import { getEnv } from '@/lib/config/env';
import {
  answerPrompt,
  askForNotificationsAfterRide,
  readPushPermission,
  turnOnNotifications,
  usePushStore,
} from '@/lib/notifications';
import {
  catchUpDevice,
  forgetDevice,
  isLeaving,
  openDevice,
  registerDevice,
  removeDevice,
  setIconBadge,
} from '@/lib/notifications/device';
import { mayAsk } from '@/lib/notifications/prompt';
import { forgetAnswers, loadAnswers, NO_ANSWERS, saveAnswers } from '@/lib/notifications/state';
import { signOut } from '@/lib/session/sign-out';
import { useSessionStore } from '@/lib/session/store';

import { push, tokenFor } from '../support/push';
import { MEMBER_ID, problem, server, url } from '../support/server';

const DEVICES = url('/api/v1/me/devices');
const MARK = 'push-registered.v1';
const DAY = 24 * 60 * 60_000;
const sdk = jest.mocked(Notifications);
const calls: [method: string, body: unknown][] = [];

const record =
  (answer: () => Response = () => new HttpResponse(null, { status: 204 })) =>
  async ({ request }: { request: Request }) => {
    calls.push([request.method, await request.json()]);
    return answer() as HttpResponse<null>;
  };

beforeEach(() => {
  calls.length = 0;
  Object.assign(getEnv(), { eas: { projectId: 'project' } });
  useSessionStore.setState({ status: 'approved', memberId: MEMBER_ID, tokensPresent: true });
  server.use(http.post(DEVICES, record()), http.delete(DEVICES, record()));
});
afterEach(async () => {
  await forgetDevice();
  delete getEnv().eas;
});

describe('the push token', () => {
  const added = (native = 'native-1') => [
    'POST',
    { expo_push_token: tokenFor(native), platform: 'ios' },
  ];
  const removed = (native = 'native-1') => ['DELETE', { expo_push_token: tokenFor(native) }];

  it('is sent once per session, although reading it announces it again', async () => {
    push.set({ status: 'granted' });
    const listener = Notifications.addPushTokenListener((token) => void registerDevice(token));
    await openDevice();
    await registerDevice();
    expect(calls).toEqual([added()]);
    expect(sdk.getExpoPushTokenAsync).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project' }),
    );
    await openDevice();
    expect(calls).toHaveLength(2);
    listener.remove();
  });

  it('is sent again when the phone gets another one', async () => {
    push.set({ status: 'granted' });
    const listener = Notifications.addPushTokenListener((token) => void registerDevice(token));
    await openDevice();
    push.roll('native-2');
    await registerDevice();
    expect(calls).toEqual([added(), added('native-2')]);
    listener.remove();
  });

  it.each([
    ['nobody allowed pushes', () => push.set({ status: 'denied' })],
    ['the member waits for approval', () => useSessionStore.setState({ status: 'pending' })],
    ['the build has no Expo project', () => void delete getEnv().eas],
  ])('is not even read when %s', async (_why, arrange) => {
    push.set({ status: 'granted' });
    arrange();
    await openDevice();
    expect(calls).toEqual([]);
    expect(sdk.getExpoPushTokenAsync).not.toHaveBeenCalled();
  });

  it('is tried again after a failure', async () => {
    push.set({ status: 'granted' });
    server.use(http.post(DEVICES, () => problem(503)));
    await openDevice();
    server.use(http.post(DEVICES, record()));
    await registerDevice();
    expect(calls).toEqual([added()]);
  });

  it('is not tried again by its own announcement', async () => {
    push.set({ status: 'granted' });
    let tries = 0;
    server.use(
      http.post(DEVICES, () => {
        tries += 1;
        return problem(503);
      }),
    );
    const listener = Notifications.addPushTokenListener((token) => void registerDevice(token));
    await openDevice();
    for (let turn = 0; turn < 20; turn += 1) await new Promise((next) => setImmediate(next));
    expect(tries).toBe(1);
    // The app returns.
    await catchUpDevice();
    expect(tries).toBe(2);
    listener.remove();
  });

  it('is tried again when the phone got another one and that failed', async () => {
    push.set({ status: 'granted' });
    const listener = Notifications.addPushTokenListener((token) => void registerDevice(token));
    await openDevice();
    server.use(http.post(DEVICES, () => problem(503)));
    push.roll('native-2');
    await registerDevice();
    server.use(http.post(DEVICES, record()));
    await catchUpDevice();
    expect(calls).toEqual([added(), added('native-2')]);
    listener.remove();
  });

  it('is not kept by the SDK when Expo answers too late', async () => {
    push.set({ status: 'granted' });
    let answer: () => void = () => undefined;
    sdk.getExpoPushTokenAsync.mockImplementationOnce(
      () => new Promise((done) => (answer = () => done({ type: 'expo', data: 'late' }))),
    );
    jest.useFakeTimers();
    const waiting = openDevice();
    await jest.advanceTimersByTimeAsync(15_000);
    jest.useRealTimers();
    await waiting;
    const before = sdk.setAutoServerRegistrationEnabledAsync.mock.calls.length;
    answer();
    await new Promise((next) => setImmediate(next));
    expect(sdk.setAutoServerRegistrationEnabledAsync).toHaveBeenCalledTimes(before + 1);
    expect(calls).toEqual([]);
  });

  it('of somebody who left goes to the next approved member, without their notifications', async () => {
    push.set({ status: 'granted' });
    await openDevice();
    sdk.unregisterForNotificationsAsync.mockRejectedValueOnce(new Error('offline'));
    await forgetDevice();
    sdk.dismissAllNotificationsAsync.mockClear();
    server.use(http.post(DEVICES, () => problem(503)));
    await openDevice();
    expect(sdk.dismissAllNotificationsAsync).toHaveBeenCalled();
    // The API still has the phone on the old account.
    await expect(isLeaving()).resolves.toBe(true);
    server.use(http.post(DEVICES, record()));
    await catchUpDevice();
    await expect(isLeaving()).resolves.toBe(false);
  });

  it('of somebody who left is turned off also when the next member never got it', async () => {
    push.set({ status: 'granted' });
    await openDevice();
    sdk.unregisterForNotificationsAsync.mockRejectedValueOnce(new Error('offline'));
    await forgetDevice();
    server.use(http.post(DEVICES, () => problem(503)));
    await openDevice();
    await removeDevice();
    await expect(isLeaving()).resolves.toBe(true);
    await forgetDevice();
    expect(sdk.unregisterForNotificationsAsync).toHaveBeenCalledTimes(2);
    await expect(AsyncStorage.getItem(MARK)).resolves.toBeNull();
  });

  it('is not kept by the SDK either, whether Expo answers or not', async () => {
    push.set({ status: 'granted' });
    const off = sdk.setAutoServerRegistrationEnabledAsync;
    await openDevice();
    expect(off.mock.calls).toEqual([[false]]);
    expect(off.mock.invocationCallOrder[0]).toBeGreaterThan(
      sdk.getExpoPushTokenAsync.mock.invocationCallOrder[0] ?? Infinity,
    );
    sdk.getExpoPushTokenAsync.mockRejectedValueOnce(new Error('expo'));
    await openDevice();
    expect(off).toHaveBeenCalledTimes(2);
    // Reads the token again to name it, then ends.
    await removeDevice();
    expect(off).toHaveBeenCalledTimes(3);
    await forgetDevice();
    expect(off).toHaveBeenCalledTimes(4);
  });

  it('of somebody who left is turned off as soon as it works, also for a pending member', async () => {
    push.set({ status: 'granted' });
    await openDevice();
    sdk.unregisterForNotificationsAsync.mockRejectedValueOnce(new Error('offline'));
    await forgetDevice();
    await expect(isLeaving()).resolves.toBe(true);
    useSessionStore.setState({ status: 'pending' });
    sdk.dismissAllNotificationsAsync.mockClear();
    await catchUpDevice();
    expect(sdk.dismissAllNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(sdk.unregisterForNotificationsAsync).toHaveBeenCalledTimes(2);
    await expect(isLeaving()).resolves.toBe(false);
    await catchUpDevice();
    expect(sdk.unregisterForNotificationsAsync).toHaveBeenCalledTimes(2);
  });

  it('stays for a member who lost the approval: news about the account still arrive', async () => {
    push.set({ status: 'granted' });
    await openDevice();
    useSessionStore.setState({ status: 'suspended' });
    await catchUpDevice();
    expect(sdk.unregisterForNotificationsAsync).not.toHaveBeenCalled();
  });

  it('is never stored: the device only knows that there is one', async () => {
    push.set({ status: 'granted' });
    await openDevice();
    const stored = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
    expect(stored).toEqual([[MARK, '1']]);
  });

  it('is removed, and not registered again by a late answer', async () => {
    push.set({ status: 'granted' });
    let answer: () => void = () => undefined;
    const sending = new Promise<void>((sent) => {
      server.use(
        http.post(DEVICES, async ({ request }) => {
          sent();
          await new Promise<void>((done) => (answer = done));
          return record()({ request });
        }),
      );
    });
    const opening = openDevice();
    await sending;
    const removing = removeDevice();
    const late = registerDevice();
    answer();
    await Promise.all([opening, removing, late]);
    expect(calls).toEqual([added(), removed()]);
    await expect(AsyncStorage.getItem(MARK)).resolves.toBeNull();
  });

  it('is read again to be removed after a restart without a connection', async () => {
    await AsyncStorage.setItem(MARK, '1');
    await removeDevice();
    expect(calls).toEqual([removed()]);
  });

  it('is not removed from the account of the next member', async () => {
    push.set({ status: 'granted' });
    await openDevice();
    const removing = removeDevice();
    useSessionStore.setState({ memberId: '00000000-0000-4000-8000-000000000002' });
    await removing;
    expect(calls).toEqual([added()]);
  });

  it('stops working on the phone itself when the API was not told', async () => {
    push.set({ status: 'granted' });
    await openDevice();
    server.use(http.delete(DEVICES, () => HttpResponse.error()));
    await expect(removeDevice()).rejects.toThrow();
    sdk.unregisterForNotificationsAsync.mockRejectedValueOnce(new Error('offline'));
    await forgetDevice();
    // Kept for the next start, which tries again.
    await expect(AsyncStorage.getItem(MARK)).resolves.toBe('leaving');
    await forgetDevice();
    expect(sdk.setAutoServerRegistrationEnabledAsync).toHaveBeenLastCalledWith(false);
    expect(sdk.unregisterForNotificationsAsync).toHaveBeenCalledTimes(2);
    await expect(AsyncStorage.getItem(MARK)).resolves.toBeNull();
  });

  it('leaves the phone alone when it was never registered, but clears what is shown', async () => {
    await removeDevice();
    await forgetDevice();
    expect(calls).toEqual([]);
    expect(sdk.unregisterForNotificationsAsync).not.toHaveBeenCalled();
    expect(sdk.dismissAllNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(sdk.setBadgeCountAsync).toHaveBeenLastCalledWith(0);
  });

  it('does not wait for ever for the push service', async () => {
    push.set({ status: 'granted' });
    jest.useFakeTimers();
    sdk.getDevicePushTokenAsync.mockReturnValueOnce(new Promise(() => undefined));
    const opening = openDevice();
    await jest.advanceTimersByTimeAsync(10_000);
    await opening;
    jest.useRealTimers();
    await registerDevice();
    expect(calls).toEqual([added()]);
  });

  it('leaves the icon to Android, where 0 would remove every notification', async () => {
    const os = Platform.OS;
    Platform.OS = 'android';
    await setIconBadge(0);
    Platform.OS = os;
    expect(sdk.setBadgeCountAsync).not.toHaveBeenCalled();
  });

  it('shrugs when the phone does not take the number', async () => {
    sdk.setBadgeCountAsync.mockRejectedValueOnce(new Error('none'));
    await expect(setIconBadge(3)).resolves.toBeUndefined();
  });
});

describe('the permission', () => {
  it.each([
    ['granted', true, 'granted'],
    // Android 13 before anybody asked.
    ['denied', true, 'askable'],
    ['undetermined', true, 'askable'],
    ['denied', false, 'denied'],
  ] as const)('%s (can ask again: %s) is %s', async (status, canAskAgain, permission) => {
    push.set({ status, canAskAgain });
    await expect(readPushPermission()).resolves.toBe(permission);
  });

  it('stays as it was when the phone does not answer', async () => {
    await readPushPermission();
    sdk.getPermissionsAsync.mockRejectedValueOnce(new Error('native'));
    await expect(readPushPermission()).resolves.toBe('askable');
  });

  it('is asked for by the system if it may, else in its settings', async () => {
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    await readPushPermission();
    push.set({ answer: 'denied' });
    await turnOnNotifications();
    expect(sdk.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(openSettings).not.toHaveBeenCalled();
    await turnOnNotifications();
    expect(sdk.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('shows the closed message again if notifications go off a second time', async () => {
    await saveAnswers({ offNoticeClosed: true });
    push.set({ status: 'granted' });
    await readPushPermission();
    await expect(loadAnswers()).resolves.toMatchObject({ offNoticeClosed: false });
  });
});

describe('S-81', () => {
  const prompting = () => usePushStore.getState().prompting;
  const at = (time: number) => jest.spyOn(Date, 'now').mockReturnValue(time);
  afterEach(() => jest.mocked(Date.now).mockRestore?.());

  it('is due at first, once more after 7 days, and never after that', () => {
    expect(mayAsk(NO_ANSWERS, 0)).toBe(true);
    const once = { ...NO_ANSWERS, asked: 1, askedAt: 0 };
    expect(mayAsk(once, 7 * DAY - 1)).toBe(false);
    expect(mayAsk(once, 7 * DAY)).toBe(true);
    expect(mayAsk({ ...once, asked: 2 }, 100 * DAY)).toBe(false);
    expect(mayAsk({ ...once, systemAsked: true }, 100 * DAY)).toBe(false);
  });

  it('follows ride actions through "Agora não", also over a restart', async () => {
    at(1_000);
    await askForNotificationsAfterRide();
    expect(prompting()).toBe(true);
    await answerPrompt(false);
    expect(prompting()).toBe(false);
    expect(sdk.requestPermissionsAsync).not.toHaveBeenCalled();

    usePushStore.setState({ answers: null });
    at(1_000 + 7 * DAY - 1);
    await askForNotificationsAfterRide();
    expect(prompting()).toBe(false);

    at(1_000 + 7 * DAY);
    await askForNotificationsAfterRide();
    expect(prompting()).toBe(true);
    await answerPrompt(false);
    at(1_000 + 100 * DAY);
    await askForNotificationsAfterRide();
    expect(prompting()).toBe(false);
  });

  it('leads to the question of the system, and registers the phone', async () => {
    await openDevice();
    await askForNotificationsAfterRide();
    await answerPrompt(true);
    await registerDevice();
    expect(calls).toHaveLength(1);
    expect(prompting()).toBe(false);
  });

  it('is not shown again after a no to the system', async () => {
    push.set({ answer: 'denied' });
    await askForNotificationsAfterRide();
    await answerPrompt(true);
    push.set({ canAskAgain: true });
    at(Date.now() + 100 * DAY);
    await askForNotificationsAfterRide();
    expect(prompting()).toBe(false);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a pending member', () => useSessionStore.setState({ status: 'pending' })],
    ['somebody who already has them', () => push.set({ status: 'granted' })],
    ['somebody who turned them off', () => push.set({ status: 'denied', canAskAgain: false })],
  ])('is not for %s', async (_who, arrange) => {
    arrange();
    await askForNotificationsAfterRide();
    expect(prompting()).toBe(false);
  });

  it('is counted once when two actions end together', async () => {
    await Promise.all([askForNotificationsAfterRide(), askForNotificationsAfterRide()]);
    await expect(loadAnswers()).resolves.toMatchObject({ asked: 1 });
  });

  it('is not shown to the next person when the member left meanwhile', async () => {
    const asking = askForNotificationsAfterRide();
    await signOut('user');
    await asking;
    expect(prompting()).toBe(false);
    await expect(AsyncStorage.getItem('push-prompt.v1')).resolves.toBeNull();
  });

  it('reads nonsense as no answer', async () => {
    await forgetAnswers();
    await AsyncStorage.setItem('push-prompt.v1', '{"asked":"x"}');
    await expect(loadAnswers()).resolves.toEqual(NO_ANSWERS);
  });

  it('survives a system question that fails', async () => {
    await askForNotificationsAfterRide();
    sdk.requestPermissionsAsync.mockRejectedValueOnce(new Error('native'));
    await answerPrompt(true);
    expect(prompting()).toBe(false);
  });
});
