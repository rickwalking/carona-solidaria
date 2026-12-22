import type * as Notifications from 'expo-notifications';

type Listener<T> = (value: T) => void;

const NATIVE = 'native-1';

/** Made when the test runs: nothing in the repository looks like a real token. */
export const tokenFor = (native: string) => `${'Expo'}nentPushToken[${native}]`;

interface Phone {
  status: 'granted' | 'denied' | 'undetermined';
  canAskAgain: boolean;
  /** What the member answers to the system's question. */
  answer: 'granted' | 'denied';
  native: string;
  last: Notifications.NotificationResponse | null;
}

const fresh = (): Phone => ({
  status: 'undetermined',
  canAskAgain: true,
  answer: 'granted',
  native: NATIVE,
  last: null,
});

let phone = fresh();
const received = new Set<Listener<Notifications.Notification>>();
const tapped = new Set<Listener<Notifications.NotificationResponse>>();
const rolled = new Set<Listener<Notifications.DevicePushToken>>();

function listenTo<T>(listeners: Set<Listener<T>>) {
  return (listener: Listener<T>) => {
    listeners.add(listener);
    return { remove: () => void listeners.delete(listener) };
  };
}

const devicePushToken = () =>
  ({ type: 'ios', data: phone.native }) as Notifications.DevicePushToken;
const permission = () => ({
  status: phone.status,
  granted: phone.status === 'granted',
  canAskAgain: phone.canAskAgain,
});

let count = 0;
function notification(data: unknown): Notifications.Notification {
  count += 1;
  return {
    date: count,
    request: { identifier: `n${count}`, content: { title: 'T', body: 'B', data }, trigger: null },
  } as unknown as Notifications.Notification;
}
const response = (data: unknown) =>
  ({ notification: notification(data) }) as Notifications.NotificationResponse;

/** The phone, as the push SDK sees it. */
export const push = {
  reset(): void {
    phone = fresh();
    [received, tapped, rolled].forEach((listeners) => listeners.clear());
  },
  set(changes: Partial<Phone>): void {
    phone = { ...phone, ...changes };
  },
  /** A push arrives while the app is open. */
  receive(data: unknown): void {
    const arrived = notification(data);
    received.forEach((listener) => listener(arrived));
  },
  /** The member taps a push while the app runs. */
  tap(data: unknown): void {
    phone.last = response(data);
    tapped.forEach((listener) => listener(phone.last as Notifications.NotificationResponse));
  },
  /** The app was closed, and a tap starts it. */
  startByTap(data: unknown): void {
    phone.last = response(data);
  },
  /** The same tap again, as iOS does at a cold start. */
  repeatTap(last: Notifications.NotificationResponse): void {
    tapped.forEach((listener) => listener(last));
  },
  last: () => phone.last,
  roll(native: string): void {
    phone.native = native;
    rolled.forEach((listener) => listener(devicePushToken()));
  },
};

/** Stands in for `expo-notifications` (tests/setup.ts). */
export const pushSdk = () => ({
  AndroidImportance: { DEFAULT: 5, HIGH: 6 },
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => permission()),
  requestPermissionsAsync: jest.fn(async () => {
    phone.status = phone.answer;
    phone.canAskAgain = phone.answer === 'granted';
    return permission();
  }),
  getDevicePushTokenAsync: jest.fn(async () => {
    // The real SDK announces the token it was asked for.
    const token = devicePushToken();
    rolled.forEach((listener) => listener(token));
    return token;
  }),
  getExpoPushTokenAsync: jest.fn(async () => ({ type: 'expo', data: tokenFor(phone.native) })),
  addNotificationReceivedListener: jest.fn(listenTo(received)),
  addNotificationResponseReceivedListener: jest.fn(listenTo(tapped)),
  addPushTokenListener: jest.fn(listenTo(rolled)),
  getLastNotificationResponse: jest.fn(() => phone.last),
  clearLastNotificationResponse: jest.fn(() => void (phone.last = null)),
  dismissAllNotificationsAsync: jest.fn(async () => undefined),
  setBadgeCountAsync: jest.fn(async () => true),
  setAutoServerRegistrationEnabledAsync: jest.fn(async () => undefined),
  unregisterForNotificationsAsync: jest.fn(async () => undefined),
});
