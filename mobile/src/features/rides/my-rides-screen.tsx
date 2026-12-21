import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function MyRidesScreen() {
  const { t } = useTranslation('rides');
  return <PlaceholderScreen title={t('title')} />;
}
