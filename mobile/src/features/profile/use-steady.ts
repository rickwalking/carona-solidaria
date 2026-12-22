import { useCallback, useEffect, useRef } from 'react';

/** Longer than the second tap of a double tap takes. */
export const STEADY_MS = 700;

/**
 * For the action of a second step, which appears where the first one was: a double tap on the
 * first must not confirm it too. Presses count only after the step was on screen for a moment.
 */
export function useSteady(onPress: () => void): () => void {
  const ready = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => (ready.current = true), STEADY_MS);
    return () => {
      clearTimeout(timer);
      ready.current = false;
    };
  }, []);
  return useCallback(() => {
    if (ready.current) onPress();
  }, [onPress]);
}
