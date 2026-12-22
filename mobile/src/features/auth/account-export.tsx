import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { AppText, Heading, OnlineLineAction, space } from '@/ui';

import { useAccountExport } from './use-account-export';

/** "Seus dados" with "Baixar meus dados" (S-63 and S-22). Taking it off the screen stops it. */
export function AccountExport() {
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

const styles = StyleSheet.create({ group: { gap: space.l } });
