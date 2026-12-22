import { QueryClientProvider } from '@tanstack/react-query';
import { DarkTheme, DefaultTheme, ThemeProvider as NavigationTheme } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useMemo, type ReactNode } from 'react';
import { StatusBar } from 'react-native';

import { useAnalytics } from '@/lib/analytics/use-analytics';
import { isUpdateRequired, useConfigLifecycle, useConfigStore } from '@/lib/config/app-config';
import { queryClient } from '@/lib/query/client';
import { useQueryEnvironment } from '@/lib/query/online';
import { usePushNotifications } from '@/lib/notifications';
import { recordAccentRejected } from '@/lib/sentry/report';
import { useSessionStore } from '@/lib/session/store';
import { useSessionLifecycle } from '@/lib/session/use-session-lifecycle';
import { resolveAccent, ThemeProvider, useTheme } from '@/ui';

import { UpdateRequiredScreen } from './update-required-screen';

/**
 * Everything around the navigator: configuration, session, connection and look. A version
 * that is too old gets one screen and no navigator, so no link leads past it.
 */
export function AppShell({ children }: { children: ReactNode }) {
  useConfigLifecycle();
  useSessionLifecycle();
  useQueryEnvironment();
  useAnalytics();
  usePushNotifications();
  const { ready, gate, config } = useConfigStore();
  const booting = useSessionStore((state) => state.status === 'booting');
  const updateRequired = isUpdateRequired(gate);
  const accent = useAccent(config?.accent_color);
  const drawn = ready && (updateRequired || !booting);

  useEffect(() => {
    if (drawn) void SplashScreen.hideAsync();
  }, [drawn]);

  if (!ready) return null;
  return (
    <ThemeProvider accent={accent}>
      <QueryClientProvider client={queryClient}>
        {updateRequired ? <UpdateRequiredScreen /> : <Themed>{children}</Themed>}
      </QueryClientProvider>
    </ThemeProvider>
  );
}

function useAccent(configured: string | undefined): string | undefined {
  const accent = useMemo(
    () => (configured === undefined ? null : resolveAccent(configured)),
    [configured],
  );
  const rejected = accent?.result === 'rejected';
  useEffect(() => {
    if (rejected) recordAccentRejected();
  }, [rejected]);
  return accent?.color;
}

/** Gives the navigator our page colour, or it would flash white between two screens. */
function Themed({ children }: { children: ReactNode }) {
  const { colors, scheme } = useTheme();
  const theme = useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
    const { page, text } = colors;
    return { ...base, colors: { ...base.colors, background: page, card: page, text } };
  }, [colors, scheme]);
  return (
    <NavigationTheme value={theme}>
      <StatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'} />
      {children}
    </NavigationTheme>
  );
}
