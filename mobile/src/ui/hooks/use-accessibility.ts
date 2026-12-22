import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

type Setting = 'reduceMotionChanged' | 'screenReaderChanged';

function useSetting(event: Setting, read: () => Promise<boolean>): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let mounted = true;
    void read().then(
      (value) => mounted && setEnabled(value),
      () => undefined,
    );
    const subscription = AccessibilityInfo.addEventListener(event, setEnabled);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, [event, read]);
  return enabled;
}

const readReduceMotion = () => AccessibilityInfo.isReduceMotionEnabled();
const readScreenReader = () => AccessibilityInfo.isScreenReaderEnabled();

/** Nothing slides or scrolls by animation while this is on; only opacity changes. */
export const useReduceMotion = () => useSetting('reduceMotionChanged', readReduceMotion);

export const useScreenReader = () => useSetting('screenReaderChanged', readScreenReader);
