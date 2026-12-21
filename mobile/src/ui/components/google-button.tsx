import { GoogleSigninButton } from '@react-native-google-signin/google-signin';
import { View } from 'react-native';

import { useTheme } from '../theme/context';
import { layout } from '../theme/theme';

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
  return (
    <View style={{ minHeight: layout.touchMin, alignItems: 'flex-start' }}>
      <GoogleSigninButton
        size={GoogleSigninButton.Size.Wide}
        color={scheme === 'dark' ? GoogleSigninButton.Color.Dark : GoogleSigninButton.Color.Light}
        disabled={disabled}
        onPress={onPress}
      />
    </View>
  );
}
