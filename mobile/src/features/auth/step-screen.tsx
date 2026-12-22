import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { AppText, Rule, Screen, space } from '@/ui';

import { SignOutAction } from './sign-out-action';

const STEPS = 3;
const INKED = 7;

interface StepScreenProps {
  step: 1 | 2 | 3;
  title: string;
  onBack?: () => void;
  message?: ReactNode;
  children: ReactNode;
}

/** One step of onboarding: how far the member has come, in words and as an inked line. */
export function StepScreen({ step, title, onBack, message, children }: StepScreenProps) {
  const { t } = useTranslation('auth');
  return (
    <Screen title={title} onBack={onBack} message={message} content={children}>
      <View style={styles.progress}>
        <AppText color="onHeader">{t('step', { step, total: STEPS })}</AppText>
        <View style={styles.line}>
          <Rule seed="ahead" color="onHeader" />
          <View style={[styles.done, { width: `${(step / STEPS) * 100}%` }]}>
            <Rule seed="done" thickness={INKED} color="onHeader" />
          </View>
        </View>
        <SignOutAction />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  progress: { gap: space.s, marginTop: space.s },
  line: { height: INKED, justifyContent: 'center' },
  done: { position: 'absolute', left: 0, top: 0 },
});
