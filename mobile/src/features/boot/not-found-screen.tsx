import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { LineAction } from '@/ui';
import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function NotFoundScreen() {
  const { t } = useTranslation('common');
  const router = useRouter();
  return (
    <PlaceholderScreen title={t('notFound.title')}>
      <LineAction label={t('notFound.back')} role="link" onPress={() => router.replace('/')} />
    </PlaceholderScreen>
  );
}
