import { useTranslation } from 'react-i18next';

import { AppText, Screen } from '@/ui';

import { SignOutAction } from './sign-out-action';

/** S-14. Nothing typed is left, and there is no way back to the form. */
export function UnderAgeScreen() {
  const { t } = useTranslation('auth');
  return (
    <Screen
      title={t('underAge.title')}
      content={
        <>
          <AppText>{t('underAge.body')}</AppText>
          <SignOutAction />
        </>
      }
    />
  );
}
