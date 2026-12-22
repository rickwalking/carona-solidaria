import tokens from '../tokens.json';
import { DEFAULT_ACCENT } from './accent';

export type ColorScheme = 'light' | 'dark';
export type ColorToken = keyof typeof tokens.color.light;
export type Colors = Readonly<Record<ColorToken, string>>;

export interface Theme {
  scheme: ColorScheme;
  colors: Colors;
}

/** `accent` must come from `resolveAccent`: it replaces the header and "you" surfaces only. */
export function buildTheme(scheme: ColorScheme, accent = DEFAULT_ACCENT): Theme {
  const values = tokens.color[scheme];
  const colors = Object.fromEntries(
    Object.entries(values).map(([name, { value }]) => [name, value]),
  ) as Record<ColorToken, string>;
  colors.you = accent;
  if (scheme === 'light') colors.header = accent;
  return { scheme, colors };
}

export const space = {
  xs: tokens.space['1'],
  s: tokens.space['2'],
  m: tokens.space['3'],
  l: tokens.space['4'],
  xl: tokens.space['5'],
  xxl: tokens.space['6'],
} as const;

export const layout = tokens.layout;
/** The content stays a column of this width on a tablet, margins included. */
export const CONTENT_MAX = 560;

export const motion = {
  press: tokens.motion.press,
  join: tokens.motion.join,
  sheet: tokens.motion.sheet,
  /** Points of the `cubic-bezier` token. */
  easing: [0.22, 1, 0.36, 1],
} as const;

/** Above this text scale, things side by side become a list (DESIGN.md section 8). */
export const STACK_ABOVE = 1.5;
/** Icons next to text and tab labels stop growing here. */
export const ICON_MAX_SCALE = 1.5;
