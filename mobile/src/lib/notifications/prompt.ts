import { track } from '@/lib/analytics';
import { useSessionStore } from '@/lib/session/store';

import { askSystem, readPushPermission } from './permission';
import { loadAnswers, saveAnswers, usePushStore, type PushAnswers } from './state';

const ASK_AGAIN_AFTER_MS = 7 * 24 * 60 * 60_000;
const MAX_ASKED = 2;

/** At most twice, a week apart. After that only Perfil turns notifications on. */
export function mayAsk({ asked, askedAt, systemAsked }: PushAnswers, now: number): boolean {
  if (systemAsked || asked >= MAX_ASKED) return false;
  return askedAt === null || now - askedAt >= ASK_AGAIN_AFTER_MS;
}

/**
 * Call it after a ride action that the API accepted: an offer, a request, a seat request, an
 * accepted invitation. Shows S-81 over whatever screen comes next, when it is time to ask. It
 * never fails and needs no `await`.
 */
export async function askForNotificationsAfterRide(): Promise<void> {
  const { memberId } = useSessionStore.getState();
  const permission = await readPushPermission();
  const answers = await loadAnswers();
  const session = useSessionStore.getState();
  if (session.status !== 'approved' || session.memberId !== memberId) return;
  if (permission !== 'askable' || usePushStore.getState().prompting) return;
  if (!mayAsk(answers, Date.now())) return;
  usePushStore.setState({ prompting: true });
  // Counted when it is shown: closing the app is an answer too.
  await saveAnswers({ asked: answers.asked + 1, askedAt: Date.now() });
}

/** The answer to S-81. */
export async function answerPrompt(wanted: boolean): Promise<void> {
  const granted = wanted && (await askSystem());
  track('push_prompt_result', { granted });
  usePushStore.setState({ prompting: false });
}
