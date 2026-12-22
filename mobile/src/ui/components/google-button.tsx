import { GoogleSigninButton } from '@react-native-google-signin/google-signin';
import { useWindowDimensions, View } from 'react-native';

import { useTheme } from '../theme/context';
import { layout } from '../theme/theme';

/** Fixed by Google's SDK, in dp. The standard size has the same height and is narrower. */
export const WIDE = 312;

interface GoogleButtonProps {
  onPress: () => void;
  disabled?: boolean;
}

/**
 * Google's own button, so it follows Google's rules (DESIGN.md section 11). Do not recut,
 * recolour or restyle it, and do not ship its font.
 */
export function GoogleButton({ onPress, disabled = false }: GoogleButtonProps) {
  const { scheme } = useTheme();
  const { width } = useWindowDimensions();
  const wide = width - 2 * layout.screenMargin >= WIDE;
  return (
    <View style={{ minHeight: layout.touchMin, alignItems: 'flex-start' }}>
      <GoogleSigninButton
        size={wide ? GoogleSigninButton.Size.Wide : GoogleSigninButton.Size.Standard}
        color={scheme === 'dark' ? GoogleSigninButton.Color.Dark : GoogleSigninButton.Color.Light}
        disabled={disabled}
        onPress={onPress}
      />
    </View>
  );
}
