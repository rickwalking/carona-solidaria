import { useTranslation } from 'react-i18next';

import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function OnboardingAboutScreen() {
  const { t } = useTranslation('auth');
  return <PlaceholderScreen title={t('about.title')} />;
}
