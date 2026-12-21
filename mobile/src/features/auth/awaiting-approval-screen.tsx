import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function AwaitingApprovalScreen() {
  const { t } = useTranslation('account');
  return (
    <PlaceholderScreen title={t('awaitingApproval.title')} body={t('awaitingApproval.body')} />
  );
}
