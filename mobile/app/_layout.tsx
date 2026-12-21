import '@/i18n';

import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';

import { queryClient } from '@/lib/query/client';
import { initSentry, withErrorReporting } from '@/lib/sentry/init';
import { useNavigationBreadcrumbs } from '@/lib/sentry/use-navigation-breadcrumbs';
import { useSessionStore } from '@/lib/session/store';
import { useSessionLifecycle } from '@/lib/session/use-session-lifecycle';

initSentry();
void SplashScreen.preventAutoHideAsync();

function RootLayout() {
  useSessionLifecycle();
  useNavigationBreadcrumbs();
  const booting = useSessionStore((state) => state.status === 'booting');

  useEffect(() => {
    if (!booting) void SplashScreen.hideAsync();
  }, [booting]);

  return (
    <QueryClientProvider client={queryClient}>
      <Stack screenOptions={{ headerShown: false }} />
    </QueryClientProvider>
  );
}

export default withErrorReporting(RootLayout);
