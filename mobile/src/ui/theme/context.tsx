import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme, useWindowDimensions } from 'react-native';

import { buildTheme, ICON_MAX_SCALE, STACK_ABOVE, type ColorScheme, type Theme } from './theme';

const ThemeContext = createContext<Theme>(buildTheme('light'));

interface ThemeProviderProps {
  /** The church colour after `resolveAccent`. */
  accent?: string | undefined;
  /** Only the development gallery sets this; the app follows the system. */
  scheme?: ColorScheme | undefined;
  children: ReactNode;
}

export function ThemeProvider({ accent, scheme, children }: ThemeProviderProps) {
  const system = useColorScheme() === 'dark' ? 'dark' : 'light';
  const active = scheme ?? system;
  const theme = useMemo(() => buildTheme(active, accent), [active, accent]);
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

export const useTheme = (): Theme => useContext(ThemeContext);

export function useTextScale() {
  const { fontScale } = useWindowDimensions();
  return {
    scale: fontScale,
    /** Text is so large that columns become a list. */
    stacked: fontScale > STACK_ABOVE,
    iconScale: Math.min(Math.max(fontScale, 1), ICON_MAX_SCALE),
  };
}
