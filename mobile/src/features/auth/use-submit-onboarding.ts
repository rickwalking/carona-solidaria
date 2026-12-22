import { useRouter } from 'expo-router';
import { useState } from 'react';

import { completeOnboarding } from '@/api/generated/endpoints/auth/auth';
import { grantConsent } from '@/api/generated/endpoints/me/me';
import type { ConsentKind, OnboardingCreate } from '@/api/generated/model';
import { ApiProblem, NetworkError } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { setAnalyticsAllowed, track } from '@/lib/analytics';
import { resolveSession } from '@/lib/session/boot';
import { useSessionStore } from '@/lib/session/store';

import { refusedFields, toApiPhone, toIsoDate } from './about-form';
import { refuseUnderAge, useOnboardingDraft } from './onboarding-draft';

/** Sends the registration once, and takes the member to where the answer leads. */
export function useSubmitOnboarding() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { submit: send } = useIdempotentMutation(
    (body: OnboardingCreate, request) => completeOnboarding(body, request),
    // The body is personal data: nothing keeps it after the answer.
    { gcTime: 0 },
  );

  async function register(): Promise<void> {
    const { about, accepted } = useOnboardingDraft.getState();
    const { analytics, ...required } = accepted;
    const consents = Object.entries(required) as [ConsentKind, string][];
    await send({
      name: about.name,
      phone: toApiPhone(about.phone),
      birth_date: toIsoDate(about) ?? '',
      consents: consents.map(([kind, version]) => ({ kind, version })),
    });
    await recordOptionalConsent(analytics);
    await finish();
  }

  async function recover(problem: ApiProblem): Promise<boolean> {
    if (problem.type === 'age-below-minimum') {
      refuseUnderAge();
      return true;
    }
    switch (problem.slug) {
      case 'already-onboarded':
        // An earlier try got through, but its answer did not, so this was still to be sent.
        await recordOptionalConsent(useOnboardingDraft.getState().accepted.analytics);
        await resolveSession();
        return useSessionStore.getState().status !== 'needs_onboarding';
      case 'deletion-requested':
        // Another phone changed the account.
        await resolveSession();
        return useSessionStore.getState().status !== 'needs_onboarding';
      case 'consents-missing':
      case 'consent-version-outdated':
        await resolveSession();
        useOnboardingDraft.setState({ accepted: {}, textsChanged: true });
        router.dismissTo('/onboarding/privacy');
        return true;
      default: {
        const refused = problem.status === 422 ? refusedFields(problem.errors) : [];
        if (refused.length === 0) return false;
        useOnboardingDraft.setState({ refused });
        router.dismissTo('/onboarding/about');
        return true;
      }
    }
  }

  async function run(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await register();
    } catch (failure) {
      const handled = failure instanceof ApiProblem && (await recover(failure));
      if (!handled) setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return { submit: () => void run(), busy, error };
}

/** Optional, so it never holds up the registration. Without the record nothing is measured. */
async function recordOptionalConsent(version: string | undefined): Promise<void> {
  if (version === undefined) return;
  await grantConsent('analytics', { version }).catch(() => undefined);
}

/** Reads the new status, which moves the member on, and only then counts the event. */
async function finish(): Promise<void> {
  await resolveSession();
  // Registered, but `/me` did not answer. Trying again finds the registration done.
  if (useSessionStore.getState().status === 'needs_onboarding')
    throw new NetworkError('unreachable');
  await setAnalyticsAllowed(useSessionStore.getState().analyticsAllowed === true);
  track('onboarding_submitted', {});
}
