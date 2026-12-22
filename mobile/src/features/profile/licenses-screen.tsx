import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { FONT_LICENSES, OPEN_FONT_LICENSE } from '@/lib/licenses';
import { AppText, Heading, Screen } from '@/ui';

import { useGoBack } from './use-go-back';

const LICENSE_LANGUAGE = 'en';

/** The licences of what ships inside the app. The text is a legal one and stays in English. */
export function LicensesScreen() {
  const { t } = useTranslation('profile');
  return (
    <Screen
      title={t('licenses.title')}
      onBack={useGoBack()}
      content={
        <>
          <AppText>{t('licenses.body')}</AppText>
          {FONT_LICENSES.map(({ name, copyright }) => (
            <View key={name}>
              <Heading>{name}</Heading>
              <AppText accessibilityLanguage={LICENSE_LANGUAGE}>{copyright}</AppText>
            </View>
          ))}
          {OPEN_FONT_LICENSE.split('\n\n').map((paragraph) => (
            <AppText key={paragraph} accessibilityLanguage={LICENSE_LANGUAGE}>
              {paragraph}
            </AppText>
          ))}
        </>
      }
    />
  );
}
