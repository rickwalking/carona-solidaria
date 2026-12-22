import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function MyRidesScreen() {
  const { t } = useTranslation(['rides', 'errors']);
  const router = useRouter();
  // A link led to a ride that cannot be shown (ux-spec section 2.4). Said until the member leaves.
  const { gone } = useLocalSearchParams<{ gone?: string }>();
  useFocusEffect(useCallback(() => () => router.setParams({ gone: undefined }), [router]));
  return (
    <PlaceholderScreen
      title={t('rides:title')}
      notice={gone === undefined ? undefined : t('errors:ride-gone')}
    />
  );
}
