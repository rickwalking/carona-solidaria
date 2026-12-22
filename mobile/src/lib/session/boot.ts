import { getGetMeQueryKey } from '@/api/generated/endpoints/me/me';
import { ApiProblem, NetworkError } from '@/api/problem';
import { queryClient } from '@/lib/query/client';

import { fetchMember } from './member';
import { readCachedMember, writeCachedMember } from './member-cache';
import { signOut } from './sign-out';
import { useSessionStore } from './store';
import { getTokens, sessionEpoch } from './tokens';

/** The splash waits this long for `/me` when the device knows the last status (S-01). */
const SPLASH_LIMIT_MS = 2_000;

let running: Promise<void> | null = null;
let rerun = false;

/**
 * The boot state machine (CS-003 plan section 5): decides the session status from the
 * stored tokens and `GET /me`. Also used to re-read the status later. Calls that arrive
 * while one is running cause a single extra run, so a newer status is never missed.
 */
export function resolveSession(): Promise<void> {
  if (running) {
    rerun = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        rerun = false;
        await resolveOnce();
      } while (rerun);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function resolveOnce(): Promise<void> {
  const tokens = await getTokens();
  if (!tokens) {
    useSessionStore.setState({
      status: 'anonymous',
      memberId: null,
      analyticsAllowed: false,
      tokensPresent: false,
      offline: false,
    });
    return;
  }

  const startedAt = sessionEpoch();
  const slow =
    useSessionStore.getState().status === 'booting'
      ? setTimeout(() => void showCachedStatus(startedAt), SPLASH_LIMIT_MS)
      : undefined;
  try {
    const { member, profile } = await fetchMember();
    if (sessionEpoch() !== startedAt) return;
    // First, so that the screen the status leads to finds what it shows.
    queryClient.setQueryData(getGetMeQueryKey(), profile);
    useSessionStore.setState({
      ...member,
      tokensPresent: true,
      offline: false,
      signOutReason: null,
    });
    await writeCachedMember(member);
  } catch (error) {
    // A failed refresh, or a sign-out by the user, already moved the session on.
    if (sessionEpoch() !== startedAt) return;
    if (error instanceof ApiProblem && error.status === 401) {
      await signOut('expired');
      return;
    }
    await keepLastKnownStatus(startedAt, error instanceof NetworkError);
  } finally {
    clearTimeout(slow);
  }
}

/** `/me` takes long: go on with the last status, until the answer or the timeout corrects it. */
async function showCachedStatus(startedAt: number): Promise<void> {
  const cached = await readCachedMember();
  if (cached === null || sessionEpoch() !== startedAt) return;
  if (useSessionStore.getState().status !== 'booting') return;
  useSessionStore.setState({ ...cached, tokensPresent: true });
}

/** `/me` could not be read: stay where we are, or start from the last status seen online. */
async function keepLastKnownStatus(startedAt: number, offline: boolean): Promise<void> {
  const shown = useSessionStore.getState().status;
  const cached = shown === 'booting' || shown === 'anonymous' ? await readCachedMember() : null;
  if (sessionEpoch() !== startedAt) return;
  useSessionStore.setState({
    ...(shown === 'booting' && { status: 'anonymous' as const }),
    ...cached,
    tokensPresent: true,
    offline,
  });
}
