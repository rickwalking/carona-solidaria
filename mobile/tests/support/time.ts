import { act } from '@testing-library/react-native';

// Not the global timers, which the router's test library replaces.
const { setImmediate: nextTurn } =
  jest.requireActual<typeof import('node:timers/promises')>('node:timers/promises');

/** Lets everything that was already answered arrive, for tests that expect nothing to happen. */
export const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 50; turn++) await nextTurn();
  });

/** Longer than a new step ignores presses (`useSteady`). For screens of the router's fake time. */
export const readStep = () => act(async () => jest.advanceTimersByTime(1_000));
