import {
  AppleAuthenticationButton,
  AppleAuthenticationButtonStyle,
  AppleAuthenticationButtonType,
} from 'expo-apple-authentication';
import { useWindowDimensions, View } from 'react-native';

import { useTheme } from '../theme/context';
import { layout } from '../theme/theme';
import { WIDE } from './google-button';

interface AppleButtonProps {
  onPress: () => void;
  disabled?: boolean;
}

/** The sizes of Google's button: neither may look more important than the other. */
const STANDARD = 230;
const HEIGHT = 48;

/**
 * Apple's own button, so it follows Apple's rules (Human Interface Guidelines, read on
 * 2026-12-21): outlined on a light page, white on a dark one. iPhones only.
 */
export function AppleButton({ onPress, disabled = false }: AppleButtonProps) {
  const { scheme } = useTheme();
  const { width } = useWindowDimensions();
  const wide = width - 2 * layout.screenMargin >= WIDE;
  return (
    <View pointerEvents={disabled ? 'none' : 'auto'}>
      <AppleAuthenticationButton
        buttonType={AppleAuthenticationButtonType.SIGN_IN}
        buttonStyle={
          scheme === 'dark'
            ? AppleAuthenticationButtonStyle.WHITE
            : AppleAuthenticationButtonStyle.WHITE_OUTLINE
        }
        cornerRadius={4}
        accessibilityState={{ disabled }}
        style={{ width: wide ? WIDE : STANDARD, height: HEIGHT }}
        onPress={() => {
          // VoiceOver does not know `pointerEvents`.
          if (!disabled) onPress();
        }}
      />
    </View>
  );
}
