import { useTranslation } from 'react-i18next';
import { Linking } from 'react-native';

import { storeUrl, useConfigStore } from '@/lib/config/app-config';
import { AppMark, AppText, Screen, Signpost } from '@/ui';

/** S-02. Nothing else is reachable, so there is no way back. */
export function UpdateRequiredScreen() {
  const { t } = useTranslation('boot');
  const url = useConfigStore((state) => storeUrl(state.config));
  return (
    <Screen
      title={t('updateRequired.title')}
      content={
        <>
          <AppMark size={120} />
          <AppText>{t('updateRequired.body')}</AppText>
          {url !== null && (
            <Signpost
              label={t('updateRequired.action')}
              onPress={() => void Linking.openURL(url).catch(() => undefined)}
            />
          )}
        </>
      }
    />
  );
}
