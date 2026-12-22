import {
  getAnalytics,
  logEvent,
  resetAnalyticsData,
  setAnalyticsCollectionEnabled,
  setConsent,
} from '@react-native-firebase/analytics';

import { getEnv } from '@/lib/config/env';

import { EVENTS, type EventName, type EventParams } from './events';

export { seatsBucket } from './events';

const NO_ADS = { ad_storage: false, ad_user_data: false, ad_personalization: false } as const;

/** Collection is on. Until then events are dropped, never kept for later. */
let collecting = false;
let wanted: boolean | null = null;
/** Changes run one after the other: a withdrawal never overtakes the opt-in before it. */
let queue: Promise<void> = Promise.resolve();

/** Development builds never measure anything. */
const isMeasuredBuild = () => !__DEV__ && getEnv().variant !== 'development';

/**
 * The only switch. `allowed` is what the member agreed to, as the API knows it. Off is
 * immediate; on waits until the SDK knows the consent.
 */
export function setAnalyticsAllowed(allowed: boolean): Promise<void> {
  if (!allowed) collecting = false;
  if (!isMeasuredBuild() || allowed === wanted) return queue;
  wanted = allowed;
  queue = queue.then(allowed ? start : stop).catch(() => {
    // The SDK did not answer. Nothing is sent, and the next change tries again.
    collecting = false;
    wanted = null;
  });
  return queue;
}

async function start(): Promise<void> {
  const analytics = getAnalytics();
  await setConsent(analytics, { analytics_storage: true, ...NO_ADS });
  await setAnalyticsCollectionEnabled(analytics, true);
  collecting = wanted === true;
}

async function stop(): Promise<void> {
  const analytics = getAnalytics();
  await setAnalyticsCollectionEnabled(analytics, false);
  await setConsent(analytics, { analytics_storage: false, ...NO_ADS });
  await resetAnalyticsData(analytics);
}

/**
 * Records an event of the catalogue. The name must be written out at the call (a lint rule),
 * and parameters outside the catalogue drop the event.
 */
export function track<N extends EventName>(name: N, params: EventParams<N>): void {
  if (!collecting) return;
  const parsed = EVENTS[name].safeParse(params);
  if (!parsed.success) return;
  const analytics = getAnalytics();
  if (name === 'screen_viewed') {
    const { route } = parsed.data as EventParams<'screen_viewed'>;
    logEvent(analytics, 'screen_view', { screen_name: route, screen_class: route });
    return;
  }
  // Firebase takes text and numbers only.
  const values = Object.entries(parsed.data).map(([key, value]) => [key, String(value)]);
  logEvent(analytics, name as string, Object.fromEntries(values) as Record<string, string>);
}
