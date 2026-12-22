import * as Sentry from '@sentry/react-native';
import { screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { renderRouter } from 'expo-router/testing-library';

import { useNavigationBreadcrumbs } from '@/lib/sentry/use-navigation-breadcrumbs';

function Booking() {
  useNavigationBreadcrumbs();
  return <Text>booking</Text>;
}

it('records the route pattern, never the id or the parameters', async () => {
  await renderRouter({ 'booking/[id]': Booking }, { initialUrl: '/booking/42?phone=1' });
  expect(screen.getByText('booking')).toBeOnTheScreen();
  expect(jest.mocked(Sentry.addBreadcrumb).mock.calls).toEqual([
    [{ category: 'navigation', type: 'navigation', data: { to: '/booking/[id]' } }],
  ]);
});
