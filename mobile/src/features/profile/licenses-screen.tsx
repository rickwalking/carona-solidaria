import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { FONT_LICENSES, OPEN_FONT_LICENSE } from '@/lib/licenses';
import { AppText, Heading, Screen } from '@/ui';

const LICENSE_LANGUAGE = 'en';

/** The licences of what ships inside the app. The text is a legal one and stays in English. */
export function LicensesScreen() {
  const { t } = useTranslation('profile');
  const router = useRouter();
  // Opened by a link there is nothing to go back to.
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/profile'));
  return (
    <Screen
      title={t('licenses.title')}
      onBack={goBack}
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
