import { useMemo, useState } from 'react';

/** Pressed and focused (keyboard, switch control) for a `Pressable`. */
export function usePressState() {
  const [pressed, setPressed] = useState(false);
  const [focused, setFocused] = useState(false);
  const handlers = useMemo(
    () => ({
      onPressIn: () => setPressed(true),
      onPressOut: () => setPressed(false),
      onFocus: () => setFocused(true),
      onBlur: () => setFocused(false),
    }),
    [],
  );
  return { pressed, focused, handlers };
}
