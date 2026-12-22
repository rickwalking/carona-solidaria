import type { AppStateStatus } from 'react-native';

import { queryClient } from './client';
import { forgetReveals } from './rides';

/** How long the contact of the other person survives an app that is not in use. */
export const REVEAL_IN_BACKGROUND_MS = 5 * 60_000;

let leftAt: number | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Forgets every reveal after 5 minutes in the background. The timer does it while the phone
 * lets the app run; the clock does it at the return when the app was asleep.
 */
export function forgetRevealsInBackground(state: AppStateStatus): void {
  if (state !== 'active') {
    // `inactive` comes before `background` on iOS: it is one absence.
    if (leftAt !== null) return;
    leftAt = Date.now();
    timer = setTimeout(() => forgetReveals(queryClient), REVEAL_IN_BACKGROUND_MS);
    return;
  }
  clearTimeout(timer);
  if (leftAt !== null && Date.now() - leftAt >= REVEAL_IN_BACKGROUND_MS) forgetReveals(queryClient);
  leftAt = null;
}
