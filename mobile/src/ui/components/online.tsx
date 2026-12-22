import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type { StyleProp, ViewStyle } from 'react-native';

import { formatTime } from '@/lib/format';
import { useOnline } from '@/lib/query/online';

import { LineAction } from './line-action';
import { Message } from './notice';
import { Signpost } from './signpost';

/** A main action that changes something on the server: without a connection it says why not. */
export function OnlineSignpost(props: ComponentProps<typeof Signpost>) {
  const { t } = useTranslation('ui');
  const online = useOnline();
  return <Signpost {...props} {...(!online && { disabled: true, reason: t('offline.reason') })} />;
}

/**
 * A secondary action that needs the server. DESIGN.md section 5 has no disabled look for it: it
 * goes away, and the offline message on the same screen says why.
 */
export function OnlineLineAction(props: ComponentProps<typeof LineAction>) {
  return useOnline() ? <LineAction {...props} /> : null;
}

interface OfflineMessageProps {
  /** When the oldest thing on screen was loaded (`oldestUpdate`). Null: there is nothing. */
  updatedAt: Date | null;
  /** Says what will appear once there is a connection. */
  emptyText?: string;
  onRetry?: () => void;
  style?: StyleProp<ViewStyle>;
}

/** Under the header while there is no connection. */
export function OfflineMessage({ updatedAt, emptyText, onRetry, style }: OfflineMessageProps) {
  const { t } = useTranslation(['ui', 'errors']);
  if (useOnline()) return null;
  if (updatedAt !== null) {
    return (
      <Message style={style}>{t('ui:offline.cached', { time: formatTime(updatedAt) })}</Message>
    );
  }
  return (
    <Message style={style} {...(onRetry && { onRetry })}>
      {emptyText ?? t('errors:network')}
    </Message>
  );
}
