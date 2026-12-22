import NetInfo from '@react-native-community/netinfo';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { forgetRevealsInBackground } from './background';

// The library would test the connection by calling a Google address. The phone's own answer
// is enough, and a call to our API that fails says the rest.
NetInfo.configure({ reachabilityShouldRun: () => false });

/** Mounted once: tells TanStack Query about the connection and about the app being in use. */
export function useQueryEnvironment(): void {
  useEffect(() => {
    onlineManager.setEventListener((setOnline) =>
      NetInfo.addEventListener(({ isConnected }) => setOnline(isConnected !== false)),
    );
    const subscription = AppState.addEventListener('change', (state) => {
      // First: a screen that comes back must not load again what has to go.
      forgetRevealsInBackground(state);
      focusManager.setFocused(state === 'active');
    });
    return () => subscription.remove();
  }, []);
}

const subscribe = (onChange: () => void) => onlineManager.subscribe(onChange);
const isOnline = () => onlineManager.isOnline();

export const useOnline = (): boolean => useSyncExternalStore(subscribe, isOnline);

const subscribeToUse = (onChange: () => void) => focusManager.subscribe(onChange);
const isInUse = () => focusManager.isFocused();

/** False while the app is in the background. */
export const useAppInUse = (): boolean => useSyncExternalStore(subscribeToUse, isInUse);

/** When the oldest thing on screen was loaded, for the offline message. Null: nothing was. */
export function oldestUpdate(queries: readonly { dataUpdatedAt: number }[]): Date | null {
  const times = queries.map((query) => query.dataUpdatedAt).filter((time) => time > 0);
  return times.length === 0 ? null : new Date(Math.min(...times));
}
