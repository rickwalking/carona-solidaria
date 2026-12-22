import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { exportMe } from '@/api/generated/endpoints/me/me';
import { ApiProblem, NetworkError, problemMessageKey } from '@/api/problem';
import { shareExport } from '@/lib/export';
import { isoDate } from '@/lib/format';

/**
 * "Baixar meus dados". Not a query and not a mutation: those keep the answer, and this one has
 * everything about the member. Leaving the screen stops it, also for a page on top of it.
 */
export function useAccountExport() {
  const { t } = useTranslation(['profile', 'errors']);
  const running = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  useFocusEffect(
    useCallback(
      () => () => {
        running.current?.abort();
        running.current = null;
        setBusy(false);
      },
      [],
    ),
  );

  const start = async () => {
    if (running.current !== null) return;
    const controller = new AbortController();
    const { signal } = controller;
    running.current = controller;
    setBusy(true);
    setFailure(null);
    try {
      const data = await exportMe({ signal });
      const name = t('export.fileName', { date: isoDate(new Date()) });
      if (!signal.aborted) await shareExport(name, JSON.stringify(data, null, 2), signal);
    } catch (error) {
      if (!signal.aborted) setFailure(error);
    } finally {
      // Stopped: another one may be running by now.
      if (!signal.aborted) {
        running.current = null;
        setBusy(false);
      }
    }
  };

  const fromApi = failure instanceof ApiProblem || failure instanceof NetworkError;
  const message = fromApi ? problemMessageKey(failure) : 'profile:export.shareError';
  return { start: () => void start(), busy, error: failure === null ? null : t(message) };
}
