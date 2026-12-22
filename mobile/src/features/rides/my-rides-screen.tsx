import { useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function MyRidesScreen() {
  const { t } = useTranslation(['rides', 'errors']);
  // Not the router: its `setParams` changes the screen that opens next.
  const navigation = useNavigation<{ setParams: (params: { gone: undefined }) => void }>();
  // A link led to a ride that cannot be shown (ux-spec section 2.4). Said until the member leaves.
  const { gone } = useLocalSearchParams<{ gone?: string }>();
  useFocusEffect(useCallback(() => () => navigation.setParams({ gone: undefined }), [navigation]));
  return (
    <PlaceholderScreen
      title={t('rides:title')}
      notice={gone === undefined ? undefined : t('errors:ride-gone')}
    />
  );
}
