import '@/i18n';

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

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
  wrap: <T>(component: T): T => component,
}));

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(async () => {
  setMockSession(undefined);
  await SecureStore.deleteItemAsync('session.v1');
  await AsyncStorage.clear();
  resetTokenMemory();
  useSessionStore.setState(initialSessionState, true);
  jest.clearAllMocks();
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
