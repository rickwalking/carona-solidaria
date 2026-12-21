import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function NotApprovedScreen() {
  const { t } = useTranslation('account');
  return <PlaceholderScreen title={t('notApproved.title')} body={t('notApproved.body')} />;
}
