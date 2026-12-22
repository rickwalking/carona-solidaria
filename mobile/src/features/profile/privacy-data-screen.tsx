import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { MemberRead } from '@/api/generated/model';
import { openPrivacy, openTerms } from '@/features/auth';
import { AppText, Heading, OnlineLineAction, Screen, space, TextRow } from '@/ui';

import { AnalyticsToggle, ConsentStatus } from './consent-status';
import { ProfileOffline, WithProfile } from './profile-state';
import { useAccountExport } from './use-account-export';
import { useGoBack } from './use-go-back';

/** S-63 */
export function PrivacyDataScreen() {
  const { t } = useTranslation(['profile', 'auth']);
  return (
    <Screen
      title={t('privacy.title')}
      onBack={useGoBack()}
      message={<ProfileOffline />}
      content={
        <View style={styles.groups}>
          <View>
            <TextRow label={t('auth:consents.privacy.title')} onPress={openPrivacy} />
            <TextRow label={t('auth:consents.terms.title')} line={false} onPress={openTerms} />
          </View>
          <WithProfile>{(profile) => <Consents profile={profile} />}</WithProfile>
          <Export />
          <AppText>{t('privacy.shared')}</AppText>
        </View>
      }
    />
  );
}

function Consents({ profile: { consents } }: { profile: MemberRead }) {
  const { t } = useTranslation(['profile', 'auth']);
  const analytics = consents.find(({ kind }) => kind === 'analytics');
  return (
    <>
      <View style={styles.group}>
        <Heading>{t('privacy.consents')}</Heading>
        {consents
          .filter(({ required }) => required)
          .map((consent) => (
            <ConsentStatus key={consent.kind} consent={consent} />
          ))}
      </View>
      {analytics && (
        <View style={styles.group}>
          <Heading>{t('auth:privacy.optionalHeading')}</Heading>
          <AnalyticsToggle consent={analytics} />
        </View>
      )}
    </>
  );
}

function Export() {
  const { t } = useTranslation('profile');
  const { start, busy, error } = useAccountExport();
  return (
    <View style={styles.group}>
      <Heading>{t('privacy.data')}</Heading>
      <AppText>{t('export.note')}</AppText>
      <OnlineLineAction
        label={t('export.action')}
        busy={busy}
        busyLabel={t('export.busy')}
        error={error}
        onPress={start}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  groups: { gap: space.xl },
  group: { gap: space.l },
});
