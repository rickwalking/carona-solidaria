import '@/i18n';

import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';

import { AppShell } from '@/features/boot';
import { initSentry, withErrorReporting } from '@/lib/sentry/init';
import { useNavigationBreadcrumbs } from '@/lib/sentry/use-navigation-breadcrumbs';

initSentry();
void SplashScreen.preventAutoHideAsync();

function RootLayout() {
  useNavigationBreadcrumbs();
  return (
    <AppShell>
      <Stack screenOptions={{ headerShown: false }} />
    </AppShell>
  );
}

export default withErrorReporting(RootLayout);
