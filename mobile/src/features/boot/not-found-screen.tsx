import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function NotFoundScreen() {
  const { t } = useTranslation('common');
  return (
    <PlaceholderScreen title={t('notFound.title')}>
      <Link href="/" replace accessibilityRole="link">
        {t('notFound.back')}
      </Link>
    </PlaceholderScreen>
  );
}
