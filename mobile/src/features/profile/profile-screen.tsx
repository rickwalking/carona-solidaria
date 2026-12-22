import * as Application from 'expo-application';
import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, View } from 'react-native';

import { useGetMyLocation } from '@/api/generated/endpoints/caronas/caronas';
import { ContactRow, maskPhone, SignOutAction, useProfile } from '@/features/auth';
import { devotionalFor, useConfigStore } from '@/lib/config/app-config';
import {
  AppText,
  DevotionalText,
  ErrorText,
  Heading,
  LineAction,
  Screen,
  space,
  TextRow,
} from '@/ui';

import { ProfileOffline } from './profile-state';

/**
 * The rows whose screens belong to other stories. The route (`app/(app)/(tabs)/profile`) gives
 * the address of a screen once it exists; without it the row is not there.
 */
export interface ProfileLinks {
  /** S-32 (CS-017). */
  homeArea?: Href;
  /** S-61 (CS-020). `denied`: the phone does not let the app show any. */
  notifications?: { href: Href; denied: boolean };
  /** S-62 (CS-022). */
  blocked?: Href;
}

/** S-60 */
export function ProfileScreen({ homeArea, notifications, blocked }: ProfileLinks) {
  const { t } = useTranslation(['profile', 'account']);
  const router = useRouter();
  const openLicenses = () => router.push('/settings/licenses');
  const openDeletion = () => router.push('/settings/delete-account');
  return (
    <Screen
      title={t('title')}
      message={<ProfileOffline />}
      content={
        <View style={styles.groups}>
          <Church />
          <View>
            <YouRow />
            {homeArea && <RegionRow href={homeArea} />}
            {notifications && (
              <TextRow
                label={t('notifications.title')}
                detail={notifications.denied ? t('notifications.denied') : undefined}
                tag={notifications.denied}
                onPress={() => router.push(notifications.href)}
              />
            )}
            {blocked && <TextRow label={t('blocked')} onPress={() => router.push(blocked)} />}
            <PrivacyRow />
          </View>
          <View>
            <ContactRow label={t('help')} />
            <TextRow label={t('licenses.title')} line={false} onPress={openLicenses} />
          </View>
          <View style={styles.leave}>
            <SignOut />
            <LineAction quiet label={t('account:delete.action')} onPress={openDeletion} />
          </View>
          <Footer />
        </View>
      }
    />
  );
}

/** The logo is shown as the church supplied it, on the page colour (DESIGN.md section 10). */
function Church() {
  const config = useConfigStore((state) => state.config);
  const [failed, setFailed] = useState<string | null>(null);
  if (config === null) return null;
  const { church_name: name, logo_url: logo } = config;
  return (
    <View style={styles.church}>
      {logo !== failed && (
        <Image
          accessible={false}
          source={{ uri: logo }}
          onError={() => setFailed(logo)}
          style={styles.logo}
        />
      )}
      <Heading>{name}</Heading>
    </View>
  );
}

function YouRow() {
  const { t } = useTranslation('profile');
  const router = useRouter();
  const { data: profile } = useProfile();
  const openForm = () => router.push('/settings/edit-profile');
  const facts = [profile?.name, profile?.phone && maskPhone(profile.phone)].filter(Boolean);
  return (
    <TextRow
      label={t('you')}
      detail={facts.length > 0 ? facts.join(', ') : undefined}
      onPress={openForm}
    />
  );
}

const LOCATION_FRESH_MS = 5 * 60_000;

/** The API gives only the area, and it is kept in memory only (ADR 0012). */
function RegionRow({ href }: { href: Href }) {
  const { t } = useTranslation('profile');
  const router = useRouter();
  const { data: region } = useGetMyLocation({
    query: { staleTime: LOCATION_FRESH_MS, gcTime: LOCATION_FRESH_MS },
  });
  const missing = region?.area_point === null;
  const detail = missing
    ? t('region.missing')
    : region && t('region.set', { count: region.changes_left_today });
  return (
    <TextRow
      label={t('region.title')}
      detail={detail}
      tag={missing}
      onPress={() => router.push(href)}
    />
  );
}

/** Without a required consent the other tabs stay closed; the way out is behind this row. */
function PrivacyRow() {
  const { t } = useTranslation('profile');
  const router = useRouter();
  const { data: profile } = useProfile();
  const openPrivacyData = () => router.push('/settings/privacy-data');
  const missing = profile?.consents.some(({ required, active }) => required && !active) === true;
  return (
    <TextRow
      label={t('privacy.title')}
      detail={missing ? t('privacy.missing') : undefined}
      tag={missing}
      line={false}
      onPress={openPrivacyData}
    />
  );
}

/** "Sair", with the question on the same screen. */
function SignOut() {
  const { t } = useTranslation(['profile', 'account']);
  const [asking, setAsking] = useState(false);
  if (!asking) return <LineAction label={t('account:signOut')} onPress={() => setAsking(true)} />;
  return (
    <View style={styles.leave}>
      <ErrorText>{t('signOut.question')}</ErrorText>
      <View style={styles.answers}>
        <SignOutAction />
        <LineAction quiet label={t('signOut.cancel')} onPress={() => setAsking(false)} />
      </View>
    </View>
  );
}

function Footer() {
  const { t } = useTranslation('profile');
  // The church has no texts for this place yet: a calm one is the nearest.
  const devotional = useConfigStore((state) => devotionalFor(state.config, 'confirmation'));
  const version = Application.nativeApplicationVersion;
  return (
    <View style={styles.leave}>
      {devotional && <DevotionalText text={devotional.text} reference={devotional.reference} />}
      {version !== null && <AppText>{t('version', { version })}</AppText>}
    </View>
  );
}

const styles = StyleSheet.create({
  groups: { gap: space.xl },
  church: { gap: space.s },
  logo: { width: 96, height: 48, resizeMode: 'contain' },
  leave: { gap: space.l },
  answers: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xxl, rowGap: space.s },
});
