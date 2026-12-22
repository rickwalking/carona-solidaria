import '@/i18n';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import { configure } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';

import type React from 'react';

import { resetConfigMemory } from '@/lib/config/app-config';
import { usePendingLink } from '@/lib/linking/pending';
import { usePushStore } from '@/lib/notifications/state';
import { queryClient } from '@/lib/query/client';
import { initialSessionState, useSessionStore } from '@/lib/session/store';
import { resetTokenMemory } from '@/lib/session/tokens';

import { push } from './support/push';
import { server } from './support/server';

// The router's test library runs on fake time, which passes faster than a busy machine answers.
configure({ asyncUtilTimeout: 5_000 });

jest.mock('expo-constants', () => ({
  __esModule: true,
  ...jest.requireActual<object>('expo-constants'),
  default: { expoConfig: { extra: { variant: 'development', apiBaseUrl: 'http://api.test' } } },
}));
jest.mock('expo-application', () => ({ nativeApplicationVersion: '0.1.0' }));
jest.mock('expo-secure-store', () => {
  const items = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK: 0,
    getItemAsync: jest.fn(async (name: string) => items.get(name) ?? null),
    setItemAsync: jest.fn(async (name: string, value: string) => void items.set(name, value)),
    deleteItemAsync: jest.fn(async (name: string) => void items.delete(name)),
  };
});
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual<object>('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@sentry/react-native', () => ({
  init: jest.fn(),
  addBreadcrumb: jest.fn(),
  captureMessage: jest.fn(),
  wrap: <T>(component: T): T => component,
}));

jest.mock('@react-native-community/netinfo', () =>
  jest.requireActual<object>('@react-native-community/netinfo/jest/netinfo-mock.js'),
);
jest.mock('@react-native-firebase/analytics', () => ({
  getAnalytics: jest.fn(() => 'analytics'),
  logEvent: jest.fn(),
  resetAnalyticsData: jest.fn(async () => undefined),
  setAnalyticsCollectionEnabled: jest.fn(async () => undefined),
  setConsent: jest.fn(async () => undefined),
}));
// The real buttons are native views; these can be pressed. Tests decide what the SDKs answer.
jest.mock('@react-native-google-signin/google-signin', () => {
  const { nativeButton } =
    jest.requireActual<typeof import('./support/native-button')>('./support/native-button');
  return {
    GoogleSigninButton: Object.assign(nativeButton('Entrar com Google'), {
      Size: { Standard: 0, Wide: 1 },
      Color: { Dark: 0, Light: 1 },
    }),
    GoogleSignin: {
      configure: jest.fn(),
      hasPlayServices: jest.fn(async () => true),
      signIn: jest.fn(async () => ({ type: 'cancelled', data: null })),
      signOut: jest.fn(async () => null),
      clearCachedAccessToken: jest.fn(async () => null),
    },
  };
});
jest.mock('expo-apple-authentication', () => {
  const { nativeButton } =
    jest.requireActual<typeof import('./support/native-button')>('./support/native-button');
  return {
    AppleAuthenticationButton: nativeButton('Entrar com Apple'),
    AppleAuthenticationButtonStyle: { WHITE: 0, WHITE_OUTLINE: 1, BLACK: 2 },
    AppleAuthenticationButtonType: { SIGN_IN: 0 },
    AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
    isAvailableAsync: jest.fn(async () => true),
    signInAsync: jest.fn(),
  };
});
jest.mock(
  'expo-file-system',
  () => jest.requireActual<typeof import('./support/files')>('./support/files').fileSystem,
);
jest.mock('expo-sharing', () => ({ shareAsync: jest.fn(async () => undefined) }));
jest.mock('expo-notifications', () =>
  jest.requireActual<typeof import('./support/push')>('./support/push').pushSdk(),
);
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => ({})) }));
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  getCurrentPositionAsync: jest.fn(async () => ({
    coords: { latitude: -23.5, longitude: -46.6 },
  })),
}));
// Google Maps needs a key and a phone. The tests read what the app would draw on it.
jest.mock('react-native-maps', () => {
  const { createElement } = jest.requireActual<typeof React>('react');
  const drawn = (name: string) => (props: object) => createElement(name, props);
  return {
    __esModule: true,
    default: drawn('GoogleMap'),
    Circle: drawn('MapCircle'),
    Marker: drawn('MapMarker'),
    PROVIDER_GOOGLE: 'google',
  };
});

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(async () => {
  await SecureStore.deleteItemAsync('session.v1');
  await AsyncStorage.clear();
  resetTokenMemory();
  resetConfigMemory();
  queryClient.clear();
  onlineManager.setOnline(true);
  useSessionStore.setState(initialSessionState, true);
  usePendingLink.setState({ link: null });
  usePushStore.setState({ permission: null, answers: null, prompting: false });
  jest.clearAllMocks();
  push.reset();
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
