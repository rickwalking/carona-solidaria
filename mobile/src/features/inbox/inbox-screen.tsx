import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function InboxScreen() {
  const { t } = useTranslation('inbox');
  return <PlaceholderScreen title={t('title')} />;
}
