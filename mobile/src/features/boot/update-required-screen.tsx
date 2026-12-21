import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function UpdateRequiredScreen() {
  const { t } = useTranslation('boot');
  return <PlaceholderScreen title={t('updateRequired.title')} body={t('updateRequired.body')} />;
}
