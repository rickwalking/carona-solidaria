import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { problemMessageKey } from '@/api/problem';
import { useSessionStore } from '@/lib/session/store';
import { isAppleAvailable, isProviderDown, signInWith, type SignInProvider } from '@/lib/sign-in';
import {
  AppleButton,
  AppMark,
  AppText,
  Car,
  GoogleButton,
  Heading,
  layout,
  LineAction,
  Loading,
  Message,
  space,
  useTextScale,
  useTheme,
} from '@/ui';

import { clearDraft, startDraft } from './onboarding-draft';
import { openPrivacy, openTerms } from './open-page';

/** The buttons must be on the first screen of a small phone too. */
const MARK_SHARE_OF_HEIGHT = 0.42;
const SMALL_MARK = 144;
const NO_FIGURE_ABOVE = 1.75;
const CAR_LENGTH = 137;

/** S-10. The church is not known before sign-in, so the app shows its own name. */
export function SignInScreen() {
  const { t } = useTranslation(['auth', 'errors']);
  const { colors } = useTheme();
  const { stacked } = useTextScale();
  const { bottom } = useSafeAreaInsets();
  const { provider, error, withGoogle, withApple } = useSignIn();
  const hasApple = useAppleAvailable();
  const notice = useNotice(error);

  return (
    <ScrollView
      style={{ backgroundColor: colors.page }}
      contentContainerStyle={{ paddingBottom: bottom + space.l }}
    >
      <Mark />
      <View style={styles.content}>
        <View style={styles.title}>
          <View style={styles.grow}>
            <Heading variant="number">{t('signIn.title')}</Heading>
            <AppText>{t('signIn.subtitle')}</AppText>
          </View>
          {!stacked && (
            <Car decorative direction="to_event" offered={4} driver="" length={CAR_LENGTH} />
          )}
        </View>
        {notice !== null && <Message kind={error ? 'error' : 'info'}>{notice}</Message>}
        <View style={styles.buttons}>
          <GoogleButton disabled={provider !== null} onPress={withGoogle} />
          {hasApple && <AppleButton disabled={provider !== null} onPress={withApple} />}
          {provider !== null && <Loading />}
        </View>
        <View style={styles.links}>
          <LineAction quiet role="link" label={t('signIn.privacy')} onPress={openPrivacy} />
          <LineAction quiet role="link" label={t('signIn.terms')} onPress={openTerms} />
        </View>
      </View>
    </ScrollView>
  );
}

/** The app's figure, joined on the middle of the screen: your colour runs out to the left. */
function Mark() {
  const { colors } = useTheme();
  const { top } = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { scale, stacked } = useTextScale();
  const size = stacked ? SMALL_MARK : Math.min(width, height * MARK_SHARE_OF_HEIGHT);
  return (
    <>
      <View style={{ height: top + space.s, backgroundColor: colors.header }} />
      {scale <= NO_FIGURE_ABOVE && (
        <View style={styles.mark}>
          <View style={[styles.grow, { backgroundColor: colors.you }]} />
          <AppMark size={size} />
          <View style={styles.grow} />
        </View>
      )}
    </>
  );
}

function useSignIn() {
  const [provider, setProvider] = useState<SignInProvider | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function run(chosen: SignInProvider): Promise<void> {
    setProvider(chosen);
    setError(null);
    try {
      await signInWith(chosen, startDraft);
      // Already registered: the name is not needed.
      if (useSessionStore.getState().status !== 'needs_onboarding') clearDraft();
    } catch (failure) {
      setError(failure);
    } finally {
      setProvider(null);
    }
  }

  return {
    provider,
    error,
    withGoogle: () => void run('google'),
    withApple: () => void run('apple'),
  };
}

function useAppleAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let mounted = true;
    void isAppleAvailable().then((value) => mounted && setAvailable(value));
    return () => {
      mounted = false;
    };
  }, []);
  return available;
}

/** What went wrong now, or else why the member is here again. */
function useNotice(error: unknown): string | null {
  const { t } = useTranslation(['auth', 'errors']);
  const reason = useSessionStore((state) => state.signOutReason);
  const offline = useSessionStore((state) => state.offline);
  if (error !== null) {
    return t(isProviderDown(error) ? 'errors:provider-unavailable' : problemMessageKey(error));
  }
  if (offline) return t('errors:network');
  if (reason === 'expired') return t('signIn.expired');
  return reason === 'deleted' ? t('signIn.deleted') : null;
}

const styles = StyleSheet.create({
  mark: { flexDirection: 'row' },
  grow: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: space.xl,
    gap: space.l,
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
  },
  title: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  buttons: { gap: space.m },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xl },
});
