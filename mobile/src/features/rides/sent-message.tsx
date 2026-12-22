import { useLocalSearchParams, useRouter } from 'expo-router';

import { Message } from '@/ui';

/** After sending something. It goes away by itself and does not come back with the screen. */
export function SentMessage({ children }: { children: string }) {
  const router = useRouter();
  const { sent } = useLocalSearchParams<{ sent?: string }>();
  if (sent === undefined) return null;
  return (
    <Message kind="success" onDismiss={() => router.setParams({ sent: undefined })}>
      {children}
    </Message>
  );
}
