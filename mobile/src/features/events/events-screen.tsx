import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function EventsScreen() {
  const { t } = useTranslation('events');
  return <PlaceholderScreen title={t('title')} />;
}
