import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ApiProblem, loadProblemKey, problemMessageKey } from '@/api/problem';
import {
  readPushPermission,
  turnOnNotifications,
  usePushStore,
  type PushPermission,
} from '@/lib/notifications';
import { oldestUpdate, useOnline } from '@/lib/query/online';
import {
  AppText,
  ConsentRow,
  ErrorText,
  Heading,
  LineAction,
  Loading,
  OfflineMessage,
  Screen,
  TextRow,
} from '@/ui';

import { usePreferences, useSetPreference, type Preference } from './preferences';

/** S-61 */
export function NotificationSettingsScreen() {
  const { t } = useTranslation('notifications');
  const router = useRouter();
  const permission = usePushStore((state) => state.permission);
  useEffect(() => {
    void readPushPermission();
  }, []);
  // Opened by a link there is nothing to go back to.
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/profile'));
  return (
    <Screen
      title={t('settings.title')}
      onBack={onBack}
      content={
        <>
          {permission !== null && <PhoneRow permission={permission} />}
          <Heading>{t('settings.news')}</Heading>
          <Preferences />
          <AppText>{t('settings.quiet')}</AppText>
          <AppText>{t('settings.always')}</AppText>
        </>
      }
    />
  );
}

function PhoneRow({ permission }: { permission: PushPermission }) {
  const { t } = useTranslation('notifications');
  return (
    <TextRow
      label={t('settings.phone')}
      detail={t(`settings.${permission}`)}
      {...(permission !== 'granted' && { onPress: () => void turnOnNotifications() })}
    />
  );
}

const CHOICES = ['discovery', 'announcements'] as const satisfies readonly Preference[];

function Preferences() {
  const { t } = useTranslation(['notifications', 'errors', 'ui']);
  const query = usePreferences();
  const { set, error } = useSetPreference();
  const online = useOnline();
  const retry = () => void query.refetch();
  if (!query.data) {
    if (!online) {
      return (
        <OfflineMessage
          updatedAt={null}
          emptyText={t('notifications:settings.offlineEmpty')}
          onRetry={retry}
        />
      );
    }
    const hidden = query.error instanceof ApiProblem && query.error.type === 'member-not-approved';
    if (query.error === null || hidden) return <Loading />;
    return (
      <View>
        <ErrorText>{t(loadProblemKey(query.error))}</ErrorText>
        <LineAction label={t('ui:retry')} onPress={retry} />
      </View>
    );
  }
  const choices = query.data;
  return (
    <>
      <OfflineMessage updatedAt={oldestUpdate([query])} />
      {CHOICES.map((choice) =>
        online ? (
          <ConsentRow
            key={choice}
            title={t(`notifications:settings.${choice}`)}
            summary={t(`notifications:help.${choice}`)}
            checked={choices[choice]}
            onChange={(value) => void set(choice, value)}
          />
        ) : (
          // Nothing can be changed without a connection, so it is only told.
          <TextRow
            key={choice}
            label={t(`notifications:settings.${choice}`)}
            detail={t(`notifications:settings.${choices[choice] ? 'on' : 'off'}`)}
          />
        ),
      )}
      {error !== null && <ErrorText>{t(problemMessageKey(error))}</ErrorText>}
    </>
  );
}
