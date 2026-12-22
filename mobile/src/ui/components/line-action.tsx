import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { usePressState } from '../hooks/use-press-state';
import { layout } from '../theme/theme';
import { FocusFrame } from './focus-frame';
import { Rule } from './drawing';
import { ErrorText } from './signpost';
import { AppText } from './text';

const PRESSED_QUIET = 5;
const PRESSED = 7;

interface LineActionProps {
  label: string;
  onPress: () => void;
  /** For minor and destructive actions: thin line, medium weight. */
  quiet?: boolean;
  busy?: boolean;
  /** Instead of "Enviando", when nothing is being sent. */
  busyLabel?: string;
  error?: string | null | undefined;
  /** Opens a page or a place outside the app. */
  role?: 'button' | 'link';
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

/** The secondary action: a word on a cut line. Remove it when it is not available. */
export function LineAction({
  label,
  onPress,
  quiet = false,
  busy = false,
  busyLabel,
  error,
  role = 'button',
  accessibilityLabel,
  accessibilityHint,
  style,
}: LineActionProps) {
  const { t } = useTranslation('ui');
  const { pressed, focused, handlers } = usePressState();
  const resting = quiet ? layout.lineThin : layout.lineAction;
  const thickness = pressed && !busy ? (quiet ? PRESSED_QUIET : PRESSED) : resting;
  const text = busy ? (busyLabel ?? t('sending')) : label;
  return (
    <View style={[styles.hug, style]}>
      <Pressable
        {...handlers}
        accessibilityRole={role}
        accessibilityLabel={busy ? text : (accessibilityLabel ?? label)}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ busy }}
        onPress={() => {
          if (!busy) onPress();
        }}
        style={[styles.action, styles.hug]}
      >
        {focused && <FocusFrame />}
        <AppText variant={quiet ? 'body' : 'strong'}>{text}</AppText>
        {/* A fixed box, so a thicker line does not move anything. */}
        <View style={styles.line}>
          <Rule seed={label} thickness={thickness} />
        </View>
      </Pressable>
      {error != null && <ErrorText>{error}</ErrorText>}
    </View>
  );
}

const styles = StyleSheet.create({
  hug: { alignSelf: 'flex-start' },
  action: {
    minHeight: layout.touchMin,
    minWidth: layout.touchMin,
    justifyContent: 'center',
    paddingTop: PRESSED,
  },
  line: { height: PRESSED },
});
