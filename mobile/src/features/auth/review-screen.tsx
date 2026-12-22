import { Redirect, useFocusEffect, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { problemMessageKey } from '@/api/problem';
import { useConfigStore } from '@/lib/config/app-config';
import { AppText, LineAction, OnlineSignpost, ValueField } from '@/ui';

import { useOnboardingDraft } from './onboarding-draft';
import { StepScreen } from './step-screen';
import { useSubmitOnboarding } from './use-submit-onboarding';

const SHOWN = ['name', 'phone'] as const;

const asSentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** S-13, step 3 of 3: the only step that sends something. */
export function OnboardingReviewScreen() {
  const { t } = useTranslation(['auth', 'errors']);
  const router = useRouter();
  const approvalTime = useConfigStore((state) => state.config?.approval_time_text);
  const { about, accepted, underAge } = useOnboardingDraft();
  const { submit, busy, error } = useSubmitOnboarding();

  if (underAge) return <CloseForm />;
  if (about.name === '' || Object.keys(accepted).length === 0) {
    return <Redirect href="/onboarding/about" />;
  }

  const next = [t('review.coordinator'), approvalTime && asSentence(approvalTime)];
  const change = () => router.dismissTo('/onboarding/about');
  return (
    <StepScreen step={3} title={t('review.title')} onBack={() => router.back()}>
      <AppText>{next.filter(Boolean).join(' ')}</AppText>
      <AppText>{t('review.notice')}</AppText>
      {SHOWN.map((field) => (
        <ValueField
          key={field}
          label={t(`about.${field}`)}
          value={about[field]}
          trailing={
            <LineAction
              label={t('review.change')}
              accessibilityLabel={`${t('review.change')}: ${t(`about.${field}`)}`}
              onPress={change}
            />
          }
        />
      ))}
      <OnlineSignpost
        label={t('review.submit')}
        busy={busy}
        error={error === null ? null : t(problemMessageKey(error))}
        onPress={submit}
      />
    </StepScreen>
  );
}

/** The steps below still hold what was typed. The first one, left alone, leads on to S-14. */
function CloseForm() {
  const router = useRouter();
  useFocusEffect(useCallback(() => router.dismissTo('/onboarding/about'), [router]));
  return null;
}
