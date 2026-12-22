import * as Notifications from 'expo-notifications';
import { Linking } from 'react-native';

import { registerDevice } from './device';
import { loadAnswers, saveAnswers, usePushStore, type PushPermission } from './state';

type SystemAnswer = Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>;

function keep({ status, canAskAgain }: SystemAnswer): PushPermission {
  const permission = status === 'granted' ? 'granted' : canAskAgain ? 'askable' : 'denied';
  usePushStore.setState({ permission });
  return permission;
}

/** Reads the permission again: it changes in the settings of the phone, outside the app. */
export async function readPushPermission(): Promise<PushPermission | null> {
  try {
    const permission = keep(await Notifications.getPermissionsAsync());
    // On again: should they go off later, that is news.
    if (permission === 'granted' && (await loadAnswers()).offNoticeClosed) {
      await saveAnswers({ offNoticeClosed: false });
    }
    return permission;
  } catch {
    return usePushStore.getState().permission;
  }
}

/** The system's question. Registers this phone when the answer is yes. */
export async function askSystem(): Promise<boolean> {
  try {
    const permission = keep(await Notifications.requestPermissionsAsync());
    await saveAnswers({ systemAsked: true });
    if (permission !== 'granted') return false;
    void registerDevice();
    return true;
  } catch {
    return false;
  }
}

/** Asks if the system still lets us, and opens its settings if not. */
export async function turnOnNotifications(): Promise<void> {
  if (usePushStore.getState().permission === 'askable') await askSystem();
  else await Linking.openSettings().catch(() => undefined);
}

/** The member said no to the system. Before anybody asked, there is nothing to complain about. */
export function usePushDenied(): boolean {
  return usePushStore(
    ({ permission, answers }) =>
      permission === 'denied' || (permission === 'askable' && answers?.systemAsked === true),
  );
}
