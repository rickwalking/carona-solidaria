import * as WebBrowser from 'expo-web-browser';

import { getEnv } from '@/lib/config/env';

/**
 * Opens the coordinators' console, always at the configured address and never at one from a push
 * or a link. False when there is none or the browser did not open. The console has its own
 * sign-in.
 */
export async function openAdminConsole(): Promise<boolean> {
  const { adminBaseUrl } = getEnv();
  if (adminBaseUrl === undefined) return false;
  try {
    await WebBrowser.openBrowserAsync(adminBaseUrl);
    return true;
  } catch {
    return false;
  }
}
