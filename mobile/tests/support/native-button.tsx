import { createElement } from 'react';
import { Pressable, View, type ViewStyle } from 'react-native';

interface Props {
  onPress?: () => void;
  disabled?: boolean;
  /** One of Google's fixed sizes. */
  size?: number;
  /** Apple's button takes its size in dp. */
  style?: ViewStyle;
}

/** Stands in for a button that Google or Apple draws. The size is kept for tests to read. */
export const nativeButton = (label: string) =>
  function NativeButton({ onPress, disabled, size, style }: Props) {
    return createElement(
      View,
      { testID: `size ${size ?? style?.width}` },
      createElement(Pressable, {
        onPress,
        disabled,
        accessibilityRole: 'button',
        accessibilityLabel: label,
        style: { minHeight: 48 },
      }),
    );
  };
