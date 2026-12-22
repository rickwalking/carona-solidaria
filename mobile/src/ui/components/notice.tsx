import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { usePressState } from '../hooks/use-press-state';
import { useScreenReader } from '../hooks/use-accessibility';
import { useTextScale } from '../theme/context';
import { layout, space } from '../theme/theme';
import { CutSurface, Rule } from './drawing';
import { HalfFigure, Pair } from './figures';
import { FocusFrame } from './focus-frame';
import { Icon } from './icon';
import { LineAction } from './line-action';
import { AppText } from './text';

interface NoticeProps {
  children: string;
  /** Your tile number. */
  you: number | null;
  /** The other person, when the notice is about the two of you. */
  other?: { tile: number | null; name: string };
  style?: StyleProp<ViewStyle>;
}

/** What an action reveals, or cannot undo. Always directly above its button. */
export function Notice({ children, you, other, style }: NoticeProps) {
  const { stacked } = useTextScale();
  return (
    <View style={[stacked ? styles.noticeStacked : styles.notice, style]}>
      {other ? (
        <Pair
          decorative
          situation="about_to_confirm"
          you={you}
          other={other.tile}
          name={other.name}
          radius={22}
        />
      ) : (
        <HalfFigure tile={you} side="left" radius={28} />
      )}
      <AppText style={stacked ? undefined : styles.grow}>{children}</AppText>
    </View>
  );
}

const SUCCESS_MS = 6_000;

interface MessageProps {
  children: string;
  /** `success` goes away after 6 seconds, or asks its owner to remove it (`onDismiss`). The content of the screen repeats what it says. */
  kind?: 'info' | 'success' | 'error';
  onRetry?: () => void;
  onDismiss?: () => void;
  /** Its owner tells screen readers. */
  announced?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** One sentence between two lines at the top of the content. Not a box and not a toast. */
export function Message({
  children,
  kind = 'info',
  onRetry,
  onDismiss,
  announced = false,
  style,
}: MessageProps) {
  const { t } = useTranslation('ui');
  const [gone, setGone] = useState<string | null>(null);
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  });
  useEffect(() => {
    if (!announced) AccessibilityInfo.announceForAccessibility(children);
    if (kind !== 'success') return undefined;
    const timer = setTimeout(() => {
      if (dismiss.current) dismiss.current();
      else setGone(children);
    }, SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [children, kind, announced]);

  if (kind === 'success' && gone === children) return null;
  return (
    <View style={style}>
      <Rule seed="message-top" />
      <View style={styles.message}>
        <AppText variant="strong" accessibilityRole="alert">
          {children}
        </AppText>
        {onRetry && <LineAction label={t('retry')} onPress={onRetry} />}
      </View>
      <Rule seed="message-bottom" />
    </View>
  );
}

interface ContinueBarProps {
  /** Names the part still to come: "Continue: onde você vai esperar". */
  label: string;
  /** Scrolls there. It never submits or validates. */
  onPress: () => void;
  /** False once that part is on screen. */
  visible: boolean;
  /** The safe area below. */
  bottomInset?: number;
}

/** Fixed below a long form. Not there with a screen reader: the reading order does the job. */
export function ContinueBar({ label, onPress, visible, bottomInset = 0 }: ContinueBarProps) {
  const screenReader = useScreenReader();
  const { pressed, focused, handlers } = usePressState();
  if (!visible || screenReader) return null;
  return (
    <View style={{ paddingBottom: bottomInset }}>
      <Pressable
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
      >
        {focused && <FocusFrame />}
        <View style={styles.barLine}>
          <Rule seed="continue" thickness={pressed ? layout.lineAction : layout.lineThin} />
        </View>
        <View style={styles.bar}>
          <AppText variant="strong" style={styles.grow}>
            {label}
          </AppText>
          <Icon name="down" height={12} />
        </View>
      </Pressable>
    </View>
  );
}

interface ConsentRowProps {
  title: string;
  summary: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  onReadAll?: () => void;
  optional?: boolean;
}

/** A whole row that agrees to one thing. */
export function ConsentRow({
  title,
  summary,
  checked,
  onChange,
  onReadAll,
  optional = false,
}: ConsentRowProps) {
  const { t } = useTranslation('ui');
  const { pressed, focused, handlers } = usePressState();
  return (
    <View>
      <Pressable
        {...handlers}
        accessibilityRole="checkbox"
        accessibilityLabel={[title, optional && t('consent.optional'), summary]
          .filter(Boolean)
          .join('. ')}
        accessibilityState={{ checked }}
        onPress={() => onChange(!checked)}
      >
        {focused && <FocusFrame />}
        <View style={styles.consent}>
          <View style={styles.box}>
            <CutSurface shape="block" seed="consent" color="you" outlined={!checked} />
            {checked && <Icon name="check" color="onYou" />}
          </View>
          <View style={styles.grow}>
            <AppText variant="strong">{title}</AppText>
            {optional && <AppText>{t('consent.optional')}</AppText>}
            <AppText>{summary}</AppText>
          </View>
        </View>
        <View style={styles.consentLine}>
          {(checked || pressed) && <Rule seed={title} thickness={layout.lineAction} />}
        </View>
      </Pressable>
      {onReadAll && (
        <LineAction
          quiet
          role="link"
          label={t('readAll')}
          accessibilityLabel={`${t('readAll')}: ${title}`}
          onPress={onReadAll}
          style={styles.readAll}
        />
      )}
    </View>
  );
}

interface DevotionalTextProps {
  /** From `/config`, curated by the church. Never a text of the app. */
  text: string;
  reference?: string | null;
  style?: StyleProp<ViewStyle>;
}

/** Only in calm moments, never above privacy text. One element for a screen reader. */
export function DevotionalText({ text, reference, style }: DevotionalTextProps) {
  return (
    <View accessible style={style}>
      <AppText variant="head">{text}</AppText>
      {reference != null && reference !== '' && <AppText>{reference}</AppText>}
    </View>
  );
}

interface EmptyStateProps {
  /** What will appear here. */
  children: string;
  action?: ReactNode;
  devotional?: { text: string; reference?: string | null } | null;
}

export function EmptyState({ children, action, devotional }: EmptyStateProps) {
  return (
    <View style={styles.empty}>
      <AppText>{children}</AppText>
      {action}
      {devotional && <DevotionalText {...devotional} />}
    </View>
  );
}

const LOADING_DELAY_MS = 300;

/** Words instead of a spinner or grey blocks, and only when loading takes noticeably long. */
export function Loading({ what = 'generic' }: { what?: 'generic' | 'events' | 'rides' }) {
  const { t } = useTranslation('ui');
  const [late, setLate] = useState(false);
  const label = t(`loading.${what}`);
  useEffect(() => {
    const timer = setTimeout(() => {
      setLate(true);
      AccessibilityInfo.announceForAccessibility(label);
    }, LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [label]);
  return (
    <View accessibilityState={{ busy: true }} style={styles.loading}>
      {late && <AppText>{label}</AppText>}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  noticeStacked: { gap: space.m },
  grow: { flex: 1 },
  message: { paddingVertical: space.m },
  barLine: { height: layout.lineAction },
  bar: {
    minHeight: layout.touchMin,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.m,
    paddingHorizontal: layout.screenMargin,
    paddingVertical: space.s,
  },
  consent: { flexDirection: 'row', gap: space.m, minHeight: layout.touchMin, paddingTop: space.s },
  box: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  consentLine: { height: layout.lineAction, marginTop: space.s },
  readAll: { marginLeft: 32 + space.m, marginTop: space.s },
  empty: { gap: space.l },
  loading: { minHeight: 24 },
});
