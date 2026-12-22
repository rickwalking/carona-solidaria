import { useCallback, useState } from 'react';
import type { LayoutChangeEvent } from 'react-native';

export interface Size {
  width: number;
  height: number;
}

/** Cut shapes are drawn at their real size, so they wait for the layout. */
export function useSize() {
  const [size, setSize] = useState<Size | null>(null);
  const onLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    const width = Math.round(nativeEvent.layout.width);
    const height = Math.round(nativeEvent.layout.height);
    setSize((old) => (old?.width === width && old.height === height ? old : { width, height }));
  }, []);
  return [size !== null && size.width > 0 ? size : null, onLayout] as const;
}
