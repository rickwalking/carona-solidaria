import { gateRedirect, homeFor } from '@/lib/session/gate';
import type { SessionStatus } from '@/lib/session/status';

const HOMES: [Exclude<SessionStatus, 'booting'>, string][] = [
  ['anonymous', '/(auth)/sign-in'],
  ['needs_onboarding', '/(auth)/onboarding/about'],
  ['pending', '/(pending)/awaiting-approval'],
  ['rejected', '/(pending)/not-approved'],
  ['suspended', '/(pending)/suspended'],
  ['deletion_requested', '/(pending)/restore'],
  ['approved', '/(app)/(tabs)/events'],
];
const segmentsOf = (route: string) => route.slice(1).split('/');

it('waits while booting', () => {
  expect(homeFor('booting')).toBeNull();
  expect(gateRedirect('booting', ['(app)'])).toBeNull();
});

describe.each(HOMES)('%s', (status, home) => {
  it('stays on its own screen and leaves every other one', () => {
    expect(homeFor(status)).toBe(home);
    for (const [, route] of HOMES) {
      expect(gateRedirect(status, segmentsOf(route))).toBe(route === home ? null : home);
    }
  });
});

it('lets approved members anywhere in the app group, and nobody else', () => {
  expect(gateRedirect('approved', ['(app)', 'event', '[id]'])).toBeNull();
  expect(gateRedirect('pending', ['(app)', 'event', '[id]'])).toBe('/(pending)/awaiting-approval');
});

it('has the deletion for who waits or was refused, and for nobody else without the tabs', () => {
  const [route, own] = [
    ['(pending)', 'delete-account'],
    ['(app)', 'settings', 'delete-account'],
  ];
  const allowed = (path: string[]) =>
    HOMES.map(([status]) => status).filter((status) => gateRedirect(status, path) === null);
  expect(allowed(route)).toEqual(['pending', 'rejected']);
  expect(allowed(own)).toEqual(['approved']);
});

it('gives a suspended member one screen, and nothing where the data or the deletion is', () => {
  for (const path of [
    ['(pending)', 'delete-account'],
    ['(app)', 'settings', 'privacy-data'],
    ['(app)', 'settings', 'delete-account'],
    ['(app)', '(tabs)', 'profile'],
  ]) {
    expect(gateRedirect('suspended', path)).toBe('/(pending)/suspended');
  }
});
