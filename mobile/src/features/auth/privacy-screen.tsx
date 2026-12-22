import { Redirect, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import type { ConsentKind } from '@/api/generated/model';
import { AppText, ConsentRow, Heading, LineAction, Loading, Message, Signpost } from '@/ui';

import { useOnboardingDraft } from './onboarding-draft';
import { openPrivacy, openTerms } from './open-page';
import { StepScreen } from './step-screen';
import { useOfChurch, useProfile } from './use-profile';

/** S-12, step 2 of 3. Each consent is its own choice, and none is made for the member. */
export function OnboardingPrivacyScreen() {
  const { t } = useTranslation('auth');
  const router = useRouter();
  const church = useOfChurch();
  const { about, accepted, textsChanged, underAge } = useOnboardingDraft();
  const { data: profile, isError, refetch } = useProfile();

  if (underAge) return <Redirect href="/onboarding/under-age" />;
  if (about.name === '') return <Redirect href="/onboarding/about" />;

  const versions = new Map(profile?.consents.map((c) => [c.kind, c.current_version]));
  const isAccepted = (kind: ConsentKind) =>
    versions.has(kind) && accepted[kind] === versions.get(kind);
  const choose = (kind: ConsentKind) => ({
    checked: isAccepted(kind),
    onChange: (checked: boolean) => {
      const version = versions.get(kind);
      const { [kind]: _before, ...others } = useOnboardingDraft.getState().accepted;
      useOnboardingDraft.setState({
        accepted: checked && version !== undefined ? { ...others, [kind]: version } : others,
      });
    },
  });
  const rows = {
    terms: choose('terms'),
    privacy: choose('privacy'),
    location: choose('location'),
    church_membership: choose('church_membership'),
    analytics: choose('analytics'),
  };
  const goOn = () => {
    useOnboardingDraft.setState({ textsChanged: false });
    router.push('/onboarding/review');
  };
  const missing = !(['terms', 'privacy', 'location', 'church_membership'] as const).every(
    isAccepted,
  );

  const content =
    profile === undefined ? (
      isError ? (
        <Message kind="error" onRetry={() => void refetch()}>
          {t('loadError')}
        </Message>
      ) : (
        <Loading />
      )
    ) : (
      <>
        <AppText>{t('privacy.intro')}</AppText>
        <ConsentRow
          {...rows.terms}
          title={t('consents.terms.title')}
          summary={t('consents.terms.summary')}
          onReadAll={openTerms}
        />
        <ConsentRow
          {...rows.privacy}
          title={t('consents.privacy.title')}
          summary={t('consents.privacy.summary')}
          onReadAll={openPrivacy}
        />
        <ConsentRow
          {...rows.location}
          title={t('consents.location.title')}
          summary={t('consents.location.summary')}
          onReadAll={openPrivacy}
        />
        <Heading>{t('privacy.churchHeading')}</Heading>
        <ConsentRow
          {...rows.church_membership}
          title={t('consents.church.title')}
          summary={t('consents.church.summary', { ofChurch: church })}
          onReadAll={openPrivacy}
        />
        <Heading>{t('privacy.optionalHeading')}</Heading>
        <ConsentRow
          {...rows.analytics}
          optional
          title={t('consents.analytics.title')}
          summary={t('consents.analytics.summary')}
        />
        <LineAction quiet role="link" label={t('consents.analytics.more')} onPress={openPrivacy} />
        <AppText>{t('privacy.minors')}</AppText>
        <Signpost
          label={t('continue')}
          disabled={missing}
          reason={t('privacy.missing')}
          onPress={goOn}
        />
      </>
    );

  return (
    <StepScreen
      step={2}
      title={t('privacy.title')}
      onBack={() => router.back()}
      message={textsChanged && <Message>{t('privacy.textsChanged')}</Message>}
    >
      {content}
    </StepScreen>
  );
}
