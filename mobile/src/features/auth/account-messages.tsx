import { useTranslation } from 'react-i18next';

import { resolveSession } from '@/lib/session/boot';
import { useSessionStore } from '@/lib/session/store';
import { Message, OfflineMessage } from '@/ui';

import { useProfile } from './use-profile';

const forget = () => useSessionStore.setState({ justRestored: false });

/** On the first screen after restoring the account. It goes away by itself. */
export function AccountRestoredMessage() {
  const { t } = useTranslation('account');
  const restored = useSessionStore((state) => state.justRestored);
  if (!restored) return null;
  return (
    <Message kind="success" onDismiss={forget}>
      {t('restore.done')}
    </Message>
  );
}

/** Above the text of every account status. */
export function AccountMessages() {
  const { data, dataUpdatedAt } = useProfile();
  return (
    <>
      <OfflineMessage
        updatedAt={data === undefined ? null : new Date(dataUpdatedAt)}
        onRetry={() => void resolveSession()}
      />
      <AccountRestoredMessage />
    </>
  );
}
