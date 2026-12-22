import * as Firebase from '@react-native-firebase/analytics';

import { seatsBucket, setAnalyticsAllowed, track } from '@/lib/analytics';
import { EVENTS, type EventName } from '@/lib/analytics/events';

import { pretendBuild } from '../support/env';

const sdk = jest.mocked(Firebase);
const calls = () =>
  [sdk.setConsent, sdk.setAnalyticsCollectionEnabled, sdk.resetAnalyticsData, sdk.logEvent].flatMap(
    (fn) => (fn as jest.Mock).mock.calls.map((args: unknown[]) => args.slice(1)),
  );

let restore = () => undefined as void;
beforeEach(async () => {
  restore = pretendBuild('preview', false);
  await setAnalyticsAllowed(false);
  jest.clearAllMocks();
});
afterEach(() => restore());

const NO_ADS = { ad_storage: false, ad_user_data: false, ad_personalization: false };

it('drops what happened before the opt-in, for good', async () => {
  track('map_toggled', {});
  await setAnalyticsAllowed(true);
  expect(sdk.logEvent).not.toHaveBeenCalled();
  track('offer_created', { direction: 'round_trip', seats_bucket: seatsBucket(4) });
  expect(sdk.logEvent).toHaveBeenCalledTimes(1);
  expect(sdk.logEvent).toHaveBeenCalledWith('analytics', 'offer_created', {
    direction: 'round_trip',
    seats_bucket: '3+',
  });
});

it('gives consent for analytics only, before it collects', async () => {
  await setAnalyticsAllowed(true);
  expect(calls()).toEqual([[{ analytics_storage: true, ...NO_ADS }], [true]]);
  const [consent] = sdk.setConsent.mock.invocationCallOrder;
  const [collect] = sdk.setAnalyticsCollectionEnabled.mock.invocationCallOrder;
  expect(consent).toBeLessThan(collect ?? 0);
});

it('stops at once when the consent is withdrawn, and resets the device', async () => {
  await setAnalyticsAllowed(true);
  jest.clearAllMocks();
  const stopping = setAnalyticsAllowed(false);
  track('map_toggled', {});
  await stopping;
  expect(sdk.setAnalyticsCollectionEnabled).toHaveBeenCalledWith('analytics', false);
  expect(sdk.setConsent).toHaveBeenCalledWith('analytics', { analytics_storage: false, ...NO_ADS });
  expect(sdk.resetAnalyticsData).toHaveBeenCalledTimes(1);
  expect(sdk.logEvent).not.toHaveBeenCalled();
});

it('tries every step of a withdrawal, and again until it worked', async () => {
  await setAnalyticsAllowed(true);
  jest.clearAllMocks();
  sdk.setAnalyticsCollectionEnabled.mockRejectedValueOnce(new Error('native'));
  await setAnalyticsAllowed(false);
  expect(sdk.setConsent).toHaveBeenCalledTimes(1);
  expect(sdk.resetAnalyticsData).toHaveBeenCalledTimes(1);
  await setAnalyticsAllowed(false);
  expect(sdk.setAnalyticsCollectionEnabled).toHaveBeenCalledTimes(2);
  await setAnalyticsAllowed(false);
  expect(sdk.setAnalyticsCollectionEnabled).toHaveBeenCalledTimes(2);
});

it('measures again when an opt-in follows a withdrawal that failed', async () => {
  await setAnalyticsAllowed(true);
  sdk.setAnalyticsCollectionEnabled.mockRejectedValueOnce(new Error('native'));
  void setAnalyticsAllowed(false);
  await setAnalyticsAllowed(true);
  jest.clearAllMocks();
  track('map_toggled', {});
  expect(sdk.logEvent).toHaveBeenCalledTimes(1);
});

it('is not confused by an old failure after three quick changes', async () => {
  sdk.setConsent.mockRejectedValueOnce(new Error('native'));
  void setAnalyticsAllowed(true);
  void setAnalyticsAllowed(false);
  await setAnalyticsAllowed(true);
  track('map_toggled', {});
  expect(sdk.logEvent).toHaveBeenCalledTimes(1);
});

it('ends off when the consent changes twice quickly', async () => {
  void setAnalyticsAllowed(true);
  await setAnalyticsAllowed(false);
  track('map_toggled', {});
  expect(sdk.logEvent).not.toHaveBeenCalled();
  expect(sdk.setAnalyticsCollectionEnabled).toHaveBeenLastCalledWith('analytics', false);
});

it('stays off when the SDK fails, and tries again', async () => {
  sdk.setConsent.mockRejectedValueOnce(new Error('native'));
  await setAnalyticsAllowed(true);
  track('map_toggled', {});
  expect(sdk.logEvent).not.toHaveBeenCalled();
  await setAnalyticsAllowed(true);
  track('map_toggled', {});
  expect(sdk.logEvent).toHaveBeenCalledTimes(1);
});

it.each([
  ['development', false],
  ['development', true],
  ['production', true],
] as const)('never starts in %s (dev bundle: %s)', async (variant, dev) => {
  restore();
  restore = pretendBuild(variant, dev);
  await setAnalyticsAllowed(true);
  track('map_toggled', {});
  expect(calls()).toEqual([]);
});

it('records a page by its pattern only', async () => {
  await setAnalyticsAllowed(true);
  track('screen_viewed', { route: '/(app)/event/[id]' });
  track('screen_viewed', { route: '/(app)/event/3f2504e0-4f89-41d3-9a0c-0305e82c3301' });
  track('screen_viewed', { route: '/event/12' });
  expect(sdk.logEvent.mock.calls.map(([, ...rest]) => rest)).toEqual([
    ['screen_view', { screen_name: '/(app)/event/[id]', screen_class: '/(app)/event/[id]' }],
  ]);
});

const PERSONAL = [
  'Maria Silva',
  '+55 11 98765-4321',
  '11987654321',
  'maria@example.org',
  '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  '-23.5505,-46.6333',
  '/event/3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  -23.5505,
  2.4,
  79,
];
const VALID: Record<EventName, Record<string, unknown>> = {
  onboarding_submitted: {},
  home_area_set: { method: 'gps' },
  seat_request_sent: { direction: 'to_event', seats_bucket: '1', with_minors: true },
  ride_request_created: { direction: 'to_event' },
  offer_created: { direction: 'to_event', seats_bucket: '2' },
  booking_decided: { decision: 'accepted', initiated_by: 'driver' },
  booking_cancelled: { by: 'passenger', late: false },
  report_sent: {},
  push_prompt_result: { granted: true },
  map_toggled: {},
  screen_viewed: { route: '/(app)/(tabs)/my-rides' },
  error_shown: { problem_type: 'offer-full' },
};

it.each(Object.keys(EVENTS) as EventName[])('%s has no room for personal data', (name) => {
  const schema = EVENTS[name];
  const valid = VALID[name];
  expect(schema.safeParse(valid).success).toBe(true);
  for (const value of PERSONAL) {
    // Not in a parameter of its own, and not in place of an allowed one.
    expect(schema.safeParse({ ...valid, extra: value }).success).toBe(false);
    for (const key of Object.keys(valid)) {
      expect(schema.safeParse({ ...valid, [key]: value }).success).toBe(false);
    }
  }
});
