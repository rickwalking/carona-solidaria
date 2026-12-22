import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from 'react-native';

import { answerPrompt, usePushStore } from '@/lib/notifications';
import { AppText, LineAction, Screen, Signpost } from '@/ui';

/** S-81, before the question of the system. */
export function PushPrompt() {
  const { t } = useTranslation('notifications');
  const prompting = usePushStore((state) => state.prompting);
  const [asking, setAsking] = useState(false);
  const answer = async (wanted: boolean) => {
    if (asking) return;
    setAsking(true);
    await answerPrompt(wanted);
    setAsking(false);
  };
  return (
    <Modal
      visible={prompting}
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => void answer(false)}
    >
      <Screen
        title={t('prompt.title')}
        content={
          <>
            <AppText>{t('prompt.body')}</AppText>
            <Signpost label={t('prompt.yes')} onPress={() => void answer(true)} />
            <LineAction label={t('prompt.no')} onPress={() => void answer(false)} />
          </>
        }
      />
    </Modal>
  );
}
