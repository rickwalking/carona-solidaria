import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function ProfileScreen() {
  const { t } = useTranslation('profile');
  return <PlaceholderScreen title={t('title')} />;
}
