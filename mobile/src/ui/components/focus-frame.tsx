import { StyleSheet, View } from 'react-native';

import { useTheme } from '../theme/context';
import { layout } from '../theme/theme';

const OUTSET = 4 + layout.lineFocus;

/** The focus line of an element without a shape of its own: 3 dp wide, 4 dp outside. */
export function FocusFrame() {
  const { colors } = useTheme();
  return (
    <View
      testID="focus-line"
      pointerEvents="none"
      style={[styles.frame, { borderColor: colors.text }]}
    />
  );
}

const styles = StyleSheet.create({
  frame: {
    position: 'absolute',
    left: -OUTSET,
    right: -OUTSET,
    top: -OUTSET,
    bottom: -OUTSET,
    borderWidth: layout.lineFocus,
  },
});
