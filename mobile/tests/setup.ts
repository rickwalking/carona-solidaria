import '@/i18n';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import type React from 'react';

import { resetConfigMemory } from '@/lib/config/app-config';
import { queryClient } from '@/lib/query/client';
import { initialSessionState, useSessionStore } from '@/lib/session/store';
import { resetTokenMemory } from '@/lib/session/tokens';

import { setMockSession } from './support/env';
import { server } from './support/server';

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
jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSigninButton: Object.assign(
    (props: object) =>
      jest.requireActual<typeof React>('react').createElement('GoogleSigninButton', props),
    {
      Size: { Standard: 0, Wide: 1 },
      Color: { Dark: 0, Light: 1 },
    },
  ),
}));

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(async () => {
  setMockSession(undefined);
  await SecureStore.deleteItemAsync('session.v1');
  await AsyncStorage.clear();
  resetTokenMemory();
  resetConfigMemory();
  queryClient.clear();
  onlineManager.setOnline(true);
  useSessionStore.setState(initialSessionState, true);
  jest.clearAllMocks();
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
