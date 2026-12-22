import { useTranslation } from 'react-i18next';

import { grantConsent } from '@/api/generated/endpoints/me/me';
import type { ConsentRead } from '@/api/generated/model';
import { ApiProblem, problemMessageKey } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { resolveSession } from '@/lib/session/boot';
import { AppText, Heading, LineAction, Message, OnlineSignpost, Screen } from '@/ui';

import { AccountActions } from './account-actions';
import { AccountExport } from './account-export';
import { AccountMessages } from './account-messages';
import { openPrivacy } from './open-page';
import { useOfChurch, useProfile } from './use-profile';

/** S-22. The member's own withdrawal of the church consent has its own text and way back. */
export function SuspendedScreen() {
  const { t } = useTranslation('account');
  const { data: profile } = useProfile();
  const withdrawn = profile?.suspension_reason === 'consent_withdrawn';
  const consent = profile?.consents.find(({ kind }) => kind === 'church_membership');
  const given = consent?.active === true;
  // Started without a connection: the reason is not known, so nobody is named.
  const reason = profile === undefined ? 'bodyUnknown' : withdrawn ? 'bodyConsent' : 'body';
  return (
    <Screen
      title={t('suspended.title')}
      message={
        <>
          <AccountMessages />
          {withdrawn && given && <Message>{t('suspended.consentGiven')}</Message>}
        </>
      }
      content={
        <>
          <AppText>{t(`suspended.${reason}`)}</AppText>
          {withdrawn && consent !== undefined && !given && <GiveConsent consent={consent} />}
          <AccountActions deleteLabel={t('delete.action')}>
            <AccountExport />
          </AccountActions>
        </>
      }
    />
  );
}

function GiveConsent({ consent }: { consent: ConsentRead }) {
  const { t } = useTranslation(['account', 'auth', 'errors', 'ui']);
  const church = useOfChurch();
  const { submit, isPending, error } = useIdempotentMutation((version: string, request) =>
    grantConsent('church_membership', { version }, request),
  );
  // A newer text: the screen shows it now, and the member decides once more.
  const outdated = (failure: unknown) =>
    failure instanceof ApiProblem && failure.slug === 'consent-version-outdated';
  const give = async () => {
    try {
      await submit(consent.current_version);
    } catch (failure) {
      if (!outdated(failure)) return;
    }
    await resolveSession();
  };
  return (
    <>
      <Heading>{t('auth:consents.church.title')}</Heading>
      <AppText>{t('auth:consents.church.summary', { ofChurch: church })}</AppText>
      <LineAction quiet role="link" label={t('ui:readAll')} onPress={openPrivacy} />
      <OnlineSignpost
        label={t('suspended.giveConsent')}
        busy={isPending}
        error={error && !outdated(error) ? t(problemMessageKey(error)) : null}
        onPress={() => void give()}
      />
    </>
  );
}
