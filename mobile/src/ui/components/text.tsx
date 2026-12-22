import { Text, type TextProps } from 'react-native';

import { useTheme } from '../theme/context';
import { maxScale, TEXT_STYLES, type TextVariant } from '../theme/fonts';
import type { ColorToken } from '../theme/theme';

export interface AppTextProps extends Omit<
  TextProps,
  'numberOfLines' | 'allowFontScaling' | 'maxFontSizeMultiplier' | 'ellipsizeMode'
> {
  variant?: TextVariant;
  color?: ColorToken;
  /** Lower limit than the variant's own; only for tab labels. */
  scaleLimit?: number;
}

/** The only text of the app. It always scales and never truncates (DESIGN.md section 8). */
export function AppText({
  variant = 'body',
  color = 'text',
  scaleLimit,
  style,
  ...props
}: AppTextProps) {
  const { colors } = useTheme();
  return (
    <Text
      {...props}
      maxFontSizeMultiplier={Math.min(scaleLimit ?? Infinity, maxScale(variant))}
      style={[TEXT_STYLES[variant], { color: colors[color] }, style]}
    />
  );
}

export function Heading({ variant = 'head', ...props }: AppTextProps) {
  return <AppText accessibilityRole="header" variant={variant} {...props} />;
}
