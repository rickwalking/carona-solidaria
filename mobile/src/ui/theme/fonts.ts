import { Platform, type TextStyle } from 'react-native';

import tokens from '../tokens.json';

/**
 * The four embedded files (`expo-font` plugin in app.config.ts). Android names a font by its
 * file, iOS by the PostScript name inside it, and for Piazzolla the two differ. Never combine
 * these with `fontWeight`: Android could draw a false bold.
 */
export const FONT_FILES = {
  'display-800': { file: 'Piazzolla-ExtraBold', postScript: 'PiazzollaRoman-ExtraBold' },
  'display-900': { file: 'Piazzolla-Black', postScript: 'PiazzollaRoman-Black' },
  'text-500': { file: 'AlegreyaSans-Medium', postScript: 'AlegreyaSans-Medium' },
  'text-800': { file: 'AlegreyaSans-ExtraBold', postScript: 'AlegreyaSans-ExtraBold' },
} as const;

export type TextVariant = keyof typeof tokens.type;

type FontKey = keyof typeof FONT_FILES;

function family(key: FontKey): string {
  const { file, postScript } = FONT_FILES[key];
  return Platform.OS === 'ios' ? postScript : file;
}

function textStyle(variant: TextVariant): TextStyle {
  const { font, weight, size, lineHeight, tracking } = tokens.type[variant];
  return {
    fontFamily: family(`${font}-${weight}` as FontKey),
    fontSize: size,
    lineHeight,
    // The token is in em, React Native wants dp.
    letterSpacing: Number((tracking * size).toFixed(2)),
    fontVariant: variant === 'number' ? ['lining-nums', 'tabular-nums'] : ['lining-nums'],
  };
}

export const TEXT_STYLES: Record<TextVariant, TextStyle> = {
  number: textStyle('number'),
  title: textStyle('title'),
  head: textStyle('head'),
  strong: textStyle('strong'),
  body: textStyle('body'),
};

export const maxScale = (variant: TextVariant): number => tokens.type[variant].maxScale;
