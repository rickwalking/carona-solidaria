import { useTranslation } from 'react-i18next';

import { AppText, Screen } from '@/ui';

import { AccountActions } from './account-actions';
import { AccountMessages } from './account-messages';

/** S-21. A sensitive moment: no devotional text, and no promise about how long data is kept. */
export function NotApprovedScreen() {
  const { t } = useTranslation('account');
  return (
    <Screen
      title={t('notApproved.title')}
      message={<AccountMessages />}
      content={
        <>
          <AppText>{t('notApproved.body')}</AppText>
          <AccountActions deleteLabel={t('delete.data')} />
        </>
      }
    />
  );
}
