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

it('has the deletion for who waits, was refused or is suspended, and nobody else without the tabs', () => {
  const [route, own] = [
    ['(pending)', 'delete-account'],
    ['(app)', 'settings', 'delete-account'],
  ];
  const allowed = (path: string[]) =>
    HOMES.map(([status]) => status).filter((status) => gateRedirect(status, path) === null);
  expect(allowed(route)).toEqual(['pending', 'rejected', 'suspended']);
  expect(allowed(own)).toEqual(['approved']);
});

it('gives a suspended member the deletion next to their screen, and nothing more', () => {
  expect(gateRedirect('suspended', ['(pending)', 'delete-account'])).toBeNull();
  for (const path of [
    ['(pending)', 'delete-account', 'more'],
    ['(app)', 'settings', 'privacy-data'],
    ['(app)', 'settings', 'delete-account'],
    ['(app)', '(tabs)', 'profile'],
  ]) {
    expect(gateRedirect('suspended', path)).toBe('/(pending)/suspended');
  }
});
