import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getGetMeQueryKey, grantConsent, withdrawConsent } from '@/api/generated/endpoints/me/me';
import { getGetMyLocationQueryKey } from '@/api/generated/endpoints/caronas/caronas';
import type { ConsentRead } from '@/api/generated/model';
import { ApiProblem, NetworkError, problemMessageKey } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { setAnalyticsAllowed } from '@/lib/analytics';
import { queryClient } from '@/lib/query/client';
import { withdrawMembership } from '@/lib/session/account';
import { resolveSession } from '@/lib/session/boot';
import { useSessionStore } from '@/lib/session/store';

import { currentMember, updateProfile } from './profile-cache';

interface Change {
  active: boolean;
  /** Of the text on the screen: what the member agrees to. */
  version: string;
}

const isOutdated = (failure: unknown) =>
  failure instanceof ApiProblem && failure.slug === 'consent-version-outdated';

/** Gives or withdraws one consent, with what follows from it on this phone. */
export function useConsentChange(consent: ConsentRead) {
  const { t } = useTranslation(['profile', 'errors']);
  /** What is on its way to the API: given, withdrawn, or nothing. */
  const [sending, setSending] = useState<boolean | null>(null);
  const { submit, error } = useIdempotentMutation((change: Change, request) =>
    apply(consent, change, request),
  );
  const message = isOutdated(error) ? 'profile:consents.textsChanged' : problemMessageKey(error);
  return {
    sending,
    error: error === null ? null : t(message),
    change: (active: boolean) => {
      setSending(active);
      submit({ active, version: consent.current_version })
        .catch(() => undefined)
        .finally(() => setSending(null));
    },
  };
}

async function apply(
  consent: ConsentRead,
  { active, version }: Change,
  request: RequestInit,
): Promise<void> {
  const { kind } = consent;
  const member = currentMember();
  if (kind === 'analytics' && !active) stopMeasuring();

  const answer = await send(consent, { active, version }, request).catch(
    async (failure: unknown) => {
      // The screen gets the new text, and the member decides once more.
      if (isOutdated(failure)) await resolveSession();
      // Perhaps it was done and only the answer was lost: `/me` knows. Not after an opt-out of
      // the analytics, which holds on this phone whatever `/me` still says.
      else if (consent.required) {
        forgetAnswers();
        void resolveSession();
      }
      throw failure;
    },
  );

  if (kind === 'church_membership' && !active) {
    await leaveApp(member);
    return;
  }
  updateProfile(member, (profile) => ({
    ...profile,
    consents: profile.consents.map((old) => (old.kind === kind ? answer : old)),
  }));
  if (consent.required) forgetAnswers();
  // Also decides whether anything may be measured now.
  await resolveSession();
}

async function send(
  consent: ConsentRead,
  { active, version }: Change,
  request: RequestInit,
): Promise<ConsentRead> {
  if (active) return grantConsent(consent.kind, { version }, request);
  if (consent.kind === 'church_membership') await withdrawMembership(request);
  else await withdrawConsent(consent.kind, request);
  return { ...consent, active: false, revoked_at: new Date().toISOString() };
}

/** At once, also when the API cannot be told: then `/me` decides again at the next start. */
function stopMeasuring(): void {
  useSessionStore.setState({ analyticsAllowed: false });
  void setAnalyticsAllowed(false);
}

/** The API suspended the account. The session moves the member to the screen that says so. */
async function leaveApp(member: string | null): Promise<void> {
  await resolveSession();
  // Withdrawn, but `/me` did not answer. Trying again changes nothing on the server.
  if (currentMember() === member && useSessionStore.getState().status === 'approved') {
    throw new NetworkError('unreachable');
  }
}

/** Every member route answers differently now. The area goes at once: it came from a position. */
function forgetAnswers(): void {
  void queryClient.resetQueries({ queryKey: getGetMyLocationQueryKey() });
  const [me] = getGetMeQueryKey();
  void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== me });
}
