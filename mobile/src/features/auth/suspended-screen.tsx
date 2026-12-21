import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function SuspendedScreen() {
  const { t } = useTranslation('account');
  return <PlaceholderScreen title={t('suspended.title')} body={t('suspended.body')} />;
}
