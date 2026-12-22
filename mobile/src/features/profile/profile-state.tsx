import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { MemberRead } from '@/api/generated/model';
import { loadProblemKey } from '@/api/problem';
import { useProfile } from '@/features/auth';
import { useOnline } from '@/lib/query/online';
import { Loading, Message, OfflineMessage } from '@/ui';

/** Under the header, while there is no connection. */
export function ProfileOffline() {
  const { data, dataUpdatedAt, refetch } = useProfile();
  return (
    <OfflineMessage
      updatedAt={data === undefined ? null : new Date(dataUpdatedAt)}
      onRetry={() => void refetch()}
    />
  );
}

/** What needs the member's data. It is only missing after a start without a connection. */
export function WithProfile({ children }: { children: (profile: MemberRead) => ReactNode }) {
  const { t } = useTranslation(['errors']);
  const { data, error, refetch } = useProfile();
  const online = useOnline();
  if (data !== undefined) return children(data);
  // `ProfileOffline` says why there is nothing.
  if (!online) return null;
  if (error === null) return <Loading />;
  return (
    <Message kind="error" onRetry={() => void refetch()}>
      {t(loadProblemKey(error))}
    </Message>
  );
}
