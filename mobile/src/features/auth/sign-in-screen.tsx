import { useTranslation } from 'react-i18next';

import { useSessionStore } from '@/lib/session/store';
import { PlaceholderScreen } from '@/ui/placeholder-screen';

export function SignInScreen() {
  const { t } = useTranslation('auth');
  const expired = useSessionStore((state) => state.signOutReason === 'expired');
  const offline = useSessionStore((state) => state.offline);
  const notice = offline ? t('signIn.offline') : expired ? t('signIn.expired') : undefined;
  return <PlaceholderScreen title={t('signIn.title')} notice={notice} />;
}
