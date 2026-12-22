import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { useMemo, type ReactNode } from 'react';

import { useSessionStore } from '@/lib/session/store';

import { queryClient } from './client';
import { persistOptionsFor } from './persistence';

/**
 * Around the screens of an approved member: restores what this member saw last and keeps it
 * up to date on the device. `signOut` deletes it.
 */
export function MemberCache({ children }: { children: ReactNode }) {
  const memberId = useSessionStore((state) => state.memberId);
  // A mocked development session has no member, so nothing is stored.
  if (memberId === null) return children;
  return (
    <PersistedCache key={memberId} memberId={memberId}>
      {children}
    </PersistedCache>
  );
}

function PersistedCache({ memberId, children }: { memberId: string; children: ReactNode }) {
  const options = useMemo(() => persistOptionsFor(memberId), [memberId]);
  return (
    <PersistQueryClientProvider client={queryClient} persistOptions={options}>
      {children}
    </PersistQueryClientProvider>
  );
}
