import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { TextRow } from '@/ui';
import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function ProfileScreen() {
  const { t } = useTranslation('profile');
  const router = useRouter();
  const openLicenses = () => router.push('/settings/licenses');
  return (
    <PlaceholderScreen title={t('title')}>
      <TextRow label={t('licenses.title')} line={false} onPress={openLicenses} />
    </PlaceholderScreen>
  );
}
