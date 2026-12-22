import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { usePressState } from '../hooks/use-press-state';
import { useTextScale } from '../theme/context';
import { maxScale } from '../theme/fonts';
import { CONTENT_MAX, layout, space } from '../theme/theme';
import { CutSurface } from './drawing';
import { AppText } from './text';

interface SignpostProps {
  label: string;
  onPress: () => void;
  /** Sending: the tip comes loose, the label changes and further taps are ignored. */
  busy?: boolean;
  /** Not available. `reason` says why, in words, right below. */
  disabled?: boolean;
  reason?: string | undefined;
  /** What went wrong. The action stays active. */
  error?: string | null | undefined;
  /** As wide as its label instead of its parent. */
  hug?: boolean;
  /** Starts with `label`, and adds whom it is about. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

/** The main action: a black signpost. One per decision. */
export function Signpost({
  label,
  onPress,
  busy = false,
  disabled = false,
  reason,
  error,
  hug = false,
  accessibilityLabel,
  accessibilityHint,
  style,
}: SignpostProps) {
  const { t } = useTranslation('ui');
  const { pressed, focused, handlers } = usePressState();
  const text = busy ? t('sending') : label;
  const hint = disabled && reason !== undefined ? reason : accessibilityHint;
  return (
    <View style={[hug && styles.hug, style]}>
      {error != null && <ErrorText style={styles.error}>{error}</ErrorText>}
      <Pressable
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={busy ? text : (accessibilityLabel ?? label)}
        accessibilityHint={hint}
        accessibilityState={{ busy, disabled }}
        aria-disabled={disabled}
        disabled={disabled}
        onPress={() => {
          if (!busy) onPress();
        }}
        style={styles.slab}
      >
        <CutSurface
          shape="slab"
          seed={label}
          color="action"
          carve="onAction"
          outlined={disabled}
          pressed={pressed && !busy}
          focused={focused}
          loose={busy}
        />
        <AppText variant="head" color={disabled ? 'text' : 'onAction'}>
          {text}
        </AppText>
      </Pressable>
      {disabled && reason !== undefined && (
        <AppText importantForAccessibility="no" style={styles.reason}>
          {reason}
        </AppText>
      )}
    </View>
  );
}

/** A bold sentence that says what went wrong. Announced when it appears. */
export function ErrorText({ children, style }: { children: string; style?: StyleProp<ViewStyle> }) {
  // A live region would do this on Android only.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(children);
  }, [children]);
  return (
    <View style={style}>
      <AppText variant="strong" accessibilityRole="alert">
        {children}
      </AppText>
    </View>
  );
}

/** A label inside a row ("Responder"). Not a control: the whole row is the touch target. */
export function SignpostLabel({ children }: { children: string }) {
  return (
    <View style={styles.small}>
      <CutSurface shape="slab" seed={children} color="action" tip={14} />
      <AppText variant="strong" color="onAction">
        {children}
      </AppText>
    </View>
  );
}

interface CrossroadsProps {
  left: { label: string; onPress: () => void };
  right: { label: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}

/** Average advance of the heading font per letter, a little on the safe side. */
const LETTER_WIDTH = 12.5;
const ARM_PADDING = 36 + space.l;

/** Side by side only while the longest word of both fits on one line. */
export function armsFit(labels: readonly string[], screenWidth: number, scale: number): boolean {
  const width = Math.min(screenWidth, CONTENT_MAX);
  const text = (width - 2 * layout.screenMargin - space.s) / 2 - ARM_PADDING;
  const longest = Math.max(...labels.flatMap((label) => label.split(' ')).map((w) => w.length));
  return longest * LETTER_WIDTH * Math.min(scale, maxScale('head')) <= text;
}

/** Two choices of equal weight, pointing apart. Hide both when the event is over and say so. */
export function Crossroads({ left, right, style }: CrossroadsProps) {
  const { stacked: largeText, scale } = useTextScale();
  const { width } = useWindowDimensions();
  const stacked = largeText || !armsFit([left.label, right.label], width, scale);
  return (
    <View style={[stacked ? styles.stacked : styles.arms, style]}>
      <Arm {...left} pointsLeft stacked={stacked} />
      <Arm {...right} stacked={stacked} />
    </View>
  );
}

interface ArmProps {
  label: string;
  onPress: () => void;
  pointsLeft?: boolean;
  stacked: boolean;
}

function Arm({ label, onPress, pointsLeft = false, stacked }: ArmProps) {
  const { pressed, focused, handlers } = usePressState();
  return (
    <Pressable
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[styles.arm, pointsLeft && styles.armLeft, !stacked && styles.half]}
    >
      <CutSurface
        shape="slab"
        seed={label}
        color="action"
        carve="onAction"
        tip={24}
        pointsLeft={pointsLeft}
        pressed={pressed}
        focused={focused}
      />
      <AppText variant="head" color="onAction">
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hug: { alignSelf: 'flex-start' },
  error: { marginBottom: space.s },
  reason: { marginTop: space.s },
  slab: {
    minHeight: layout.actionHeight,
    justifyContent: 'center',
    paddingLeft: space.l,
    paddingRight: space.xxl,
    paddingVertical: space.m,
  },
  small: {
    alignSelf: 'flex-start',
    paddingLeft: space.s,
    paddingRight: space.l,
    paddingVertical: 2,
  },
  arms: { flexDirection: 'row', gap: space.s },
  stacked: { gap: space.m },
  arm: {
    minHeight: layout.forkHeight,
    justifyContent: 'center',
    paddingLeft: space.l,
    paddingRight: 36,
    paddingVertical: space.s,
  },
  armLeft: { paddingLeft: 36, paddingRight: space.l },
  half: { flex: 1 },
});
