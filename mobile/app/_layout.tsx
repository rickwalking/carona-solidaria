import '@/i18n';

import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';

import { AppShell } from '@/features/boot';
import { deleteExports } from '@/lib/export';
import { initSentry, withErrorReporting } from '@/lib/sentry/init';
import { useNavigationBreadcrumbs } from '@/lib/sentry/use-navigation-breadcrumbs';

initSentry();
// Once per start and not with the screen, which Android can draw again while a file is shared.
deleteExports();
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
