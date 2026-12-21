import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function RestoreScreen() {
  const { t } = useTranslation('account');
  return <PlaceholderScreen title={t('restore.title')} body={t('restore.body')} />;
}
