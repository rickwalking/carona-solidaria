import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';

import type { ConsentRead } from '@/api/generated/model';
import { openPrivacy, openTerms, useOfChurch } from '@/features/auth';
import { formatFullDate } from '@/lib/format';
import { useOnline } from '@/lib/query/online';
import {
  AppText,
  ConsentRow,
  ErrorText,
  LineAction,
  OnlineLineAction,
  OnlineSignpost,
  Signpost,
  space,
  TextRow,
} from '@/ui';

import { useConsentChange } from './use-consent-change';
import { useSteady } from './use-steady';

const TEXTS = {
  terms: 'terms',
  privacy: 'privacy',
  location: 'location',
  church_membership: 'church',
  analytics: 'analytics',
} as const;

const dateOf = (date: string | null | undefined) =>
  date == null ? null : formatFullDate(new Date(date));

/** One required consent: since when, and the way to withdraw it or to give it again. */
export function ConsentStatus({ consent }: { consent: ConsentRead }) {
  const { t } = useTranslation(['profile', 'auth']);
  const { kind, active } = consent;
  const given = dateOf(consent.accepted_at);
  const withdrawn = dateOf(consent.revoked_at);
  const state = active
    ? given && t('consents.given', { date: given })
    : withdrawn
      ? t('consents.withdrawn', { date: withdrawn })
      : t('consents.missing');
  // The button that was pressed is gone after the change, so nothing else would say it.
  const announced = useRef(state);
  useEffect(() => {
    if (state && announced.current !== state) AccessibilityInfo.announceForAccessibility(state);
    announced.current = state;
  }, [state]);
  return (
    <View style={styles.block}>
      <View accessible>
        <AppText variant="strong">{t(`auth:consents.${TEXTS[kind]}.title`)}</AppText>
        {state && <AppText>{state}</AppText>}
      </View>
      {!active && <GiveAgain consent={consent} />}
      {active && (kind === 'location' || kind === 'church_membership') && (
        <Withdraw consent={consent} kind={kind} />
      )}
    </View>
  );
}

function GiveAgain({ consent }: { consent: ConsentRead }) {
  const { t } = useTranslation(['profile', 'auth', 'ui']);
  const ofChurch = useOfChurch();
  const { change, sending, error } = useConsentChange(consent);
  const text = TEXTS[consent.kind];
  return (
    <>
      <ErrorText>{t('consents.blocked')}</ErrorText>
      <AppText>{t(`auth:consents.${text}.summary`, { ofChurch })}</AppText>
      <LineAction
        quiet
        role="link"
        label={t('ui:readAll')}
        accessibilityLabel={`${t('ui:readAll')}: ${t(`auth:consents.${text}.title`)}`}
        onPress={consent.kind === 'terms' ? openTerms : openPrivacy}
      />
      <OnlineSignpost
        label={t('consents.give')}
        busy={sending !== null}
        error={error}
        onPress={() => change(true)}
      />
    </>
  );
}

interface WithdrawProps {
  consent: ConsentRead;
  kind: 'location' | 'church_membership';
}

/** The consequence comes first. Without the one about the church the account is over: twice. */
function Withdraw({ consent, kind }: WithdrawProps) {
  const { t } = useTranslation(['profile', 'auth', 'account']);
  const [step, setStep] = useState<'closed' | 'consequence' | 'again'>('closed');
  const { change, sending, error } = useConsentChange(consent);
  const close = () => setStep('closed');
  const start = () => setStep('consequence');
  const goOn = () => setStep('again');
  const cancel = sending === null && (
    <LineAction label={t('account:delete.cancel')} onPress={close} />
  );

  if (step === 'closed') {
    const label = t('consents.withdraw');
    const title = t(`auth:consents.${TEXTS[kind]}.title`);
    return (
      <OnlineLineAction
        quiet
        label={label}
        accessibilityLabel={`${label}: ${title}`}
        onPress={start}
      />
    );
  }
  if (kind === 'church_membership' && step === 'consequence') {
    return (
      <>
        <ErrorText>{t('consents.church.consequence')}</ErrorText>
        <AppText>{t('consents.church.back')}</AppText>
        <Signpost label={t('auth:continue')} onPress={goOn} />
        {cancel}
      </>
    );
  }
  const text = kind === 'location' ? 'location.consequence' : 'church.again';
  return (
    <>
      <ErrorText>{t(`consents.${text}`)}</ErrorText>
      <ConfirmWithdrawal
        label={t(`consents.${TEXTS[kind]}.confirm`)}
        busy={sending !== null}
        error={error}
        onPress={() => change(false)}
      />
      {cancel}
    </>
  );
}

/** Mounted with its step, so that `useSteady` counts from there. */
function ConfirmWithdrawal({ onPress, ...props }: ComponentProps<typeof OnlineSignpost>) {
  return <OnlineSignpost {...props} onPress={useSteady(onPress)} />;
}

/** Optional, and off until the member turns it on. */
export function AnalyticsToggle({ consent }: { consent: ConsentRead }) {
  const { t } = useTranslation(['profile', 'auth']);
  const online = useOnline();
  const { change, sending, error } = useConsentChange(consent);
  // While it is sent, the row shows what the member chose.
  const checked = sending ?? consent.active;
  const title = t('auth:consents.analytics.title');
  return (
    <View style={styles.block}>
      {online ? (
        <ConsentRow
          optional
          title={title}
          summary={t('auth:consents.analytics.summary')}
          checked={checked}
          onChange={(value) => {
            if (sending === null) change(value);
          }}
        />
      ) : (
        <TextRow label={title} detail={t(checked ? 'analytics.isOn' : 'analytics.isOff')} />
      )}
      {error !== null && <ErrorText>{error}</ErrorText>}
      {checked && <AppText>{t('analytics.off')}</AppText>}
      <LineAction
        quiet
        role="link"
        label={t('auth:consents.analytics.more')}
        onPress={openPrivacy}
      />
    </View>
  );
}

const styles = StyleSheet.create({ block: { gap: space.m } });
