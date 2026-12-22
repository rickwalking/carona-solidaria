import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { endSession } from '@/lib/session/account';
import { LineAction } from '@/ui';

/** "Sair". Works without a connection too. The gate leaves the screen when it is done. */
export function SignOutAction({ label, onLeave }: { label?: string; onLeave?: () => void }) {
  const { t } = useTranslation('account');
  const [leaving, setLeaving] = useState(false);
  const leave = () => {
    setLeaving(true);
    onLeave?.();
    void endSession();
  };
  return <LineAction label={label ?? t('signOut')} busy={leaving} onPress={leave} />;
}
