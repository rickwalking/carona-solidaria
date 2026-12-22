import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';

import type { ErrorType } from '@/api/client';
import {
  getGetMyNotificationPreferencesQueryKey,
  getMyNotificationPreferences,
  updateMyNotificationPreferences,
} from '@/api/generated/endpoints/me/me';
import type { NotificationPreferencesRead, Problem } from '@/api/generated/model';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { useSessionStore } from '@/lib/session/store';

const KEY = getGetMyNotificationPreferencesQueryKey();
const FIVE_MINUTES = 5 * 60_000;

export type Preference = keyof NotificationPreferencesRead;

export const usePreferences = () =>
  useQuery<NotificationPreferencesRead, ErrorType<Problem>>({
    queryKey: KEY,
    queryFn: ({ signal }) => getMyNotificationPreferences({ signal }),
    staleTime: FIVE_MINUTES,
    gcTime: FIVE_MINUTES,
  });

/**
 * Shows the choice at once and sends one after the other, so the last one counts. When one fails,
 * the answer of the API is shown again.
 */
export function useSetPreference() {
  const client = useQueryClient();
  const { submit } = useIdempotentMutation(updateMyNotificationPreferences);
  const [error, setError] = useState<unknown>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(0);

  const set = useCallback(
    async (preference: Preference, value: boolean): Promise<void> => {
      const { memberId } = useSessionStore.getState();
      setError(null);
      waiting.current += 1;
      await client.cancelQueries({ queryKey: KEY });
      client.setQueryData<NotificationPreferencesRead>(
        KEY,
        (old) => old && { ...old, [preference]: value },
      );
      queue.current = queue.current.then(async () => {
        let failed = false;
        try {
          const saved = await submit({ [preference]: value });
          const mine = useSessionStore.getState().memberId === memberId;
          if (mine && waiting.current === 1) client.setQueryData(KEY, saved);
        } catch (reason) {
          failed = true;
          setError(reason);
        }
        waiting.current -= 1;
        if (failed) await client.invalidateQueries({ queryKey: KEY });
      });
      await queue.current;
    },
    [client, submit],
  );
  return { set, error };
}
