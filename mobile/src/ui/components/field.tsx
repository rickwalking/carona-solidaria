import { useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';

import { usePressState } from '../hooks/use-press-state';
import { useTheme } from '../theme/context';
import { maxScale, TEXT_STYLES } from '../theme/fonts';
import { layout, space } from '../theme/theme';
import { Rule } from './drawing';
import { ErrorText } from './signpost';
import { AppText } from './text';

const FOCUSED_LINE = 7;

interface FrameProps {
  label: string;
  help?: string | undefined;
  /** Breaks the line in two and says below what to do. */
  error?: string | null | undefined;
  disabled?: boolean;
  loading?: boolean;
  /** Your half figure, before a place of yours. */
  leading?: ReactNode;
  /** A line action at the end: "Mudar". */
  trailing?: ReactNode;
  style?: StyleProp<ViewStyle>;
}

interface FieldFrameProps extends FrameProps {
  focused?: boolean;
  children: ReactNode;
}

function FieldFrame({
  label,
  help,
  error,
  disabled = false,
  leading,
  trailing,
  focused = false,
  children,
  style,
}: FieldFrameProps) {
  return (
    <View style={style}>
      <AppText variant="head" importantForAccessibility="no" accessibilityElementsHidden>
        {label}
      </AppText>
      <View style={styles.value}>
        {leading}
        <View style={styles.grow}>{children}</View>
        {trailing}
      </View>
      <View style={styles.lines}>
        {!disabled && (
          <>
            <Line seed={label} focused={focused} />
            {error != null && <Line seed={`${label}-`} focused={focused} />}
          </>
        )}
      </View>
      {error != null && <ErrorText style={styles.below}>{error}</ErrorText>}
      {help !== undefined && (
        <AppText importantForAccessibility="no" style={styles.below}>
          {help}
        </AppText>
      )}
    </View>
  );
}

const Line = ({ seed, focused }: { seed: string; focused: boolean }) => (
  <Rule seed={seed} thickness={focused ? FOCUSED_LINE : layout.lineAction} style={styles.grow} />
);

const spokenHint = (error: string | null | undefined, help: string | undefined) =>
  [error, help].filter((part) => part != null).join(' ') || undefined;

export interface TextFieldProps
  extends
    FrameProps,
    Pick<
      TextInputProps,
      | 'autoComplete'
      | 'inputMode'
      | 'keyboardType'
      | 'maxLength'
      | 'multiline'
      | 'returnKeyType'
      | 'onSubmitEditing'
      | 'textContentType'
    > {
  value: string;
  onChangeText: (value: string) => void;
  onBlur?: () => void;
  /** For a screen reader, when the label or the error belongs to a group: "Data de nascimento, dia". */
  spoken?: { label: string; error?: string | undefined };
  /** A form focuses the first field with an error through this. */
  ref?: Ref<ComponentRef<typeof TextInput>>;
}

export function TextField({
  value,
  onChangeText,
  onBlur,
  ref,
  label,
  help,
  error,
  disabled = false,
  loading = false,
  leading,
  trailing,
  style,
  spoken,
  ...input
}: TextFieldProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <FieldFrame {...{ label, help, error, disabled, leading, trailing, focused, style }}>
      {loading ? (
        <AppText accessibilityLabel={`${label}, ${t('loading.generic')}`}>
          {t('loading.generic')}
        </AppText>
      ) : (
        <TextInput
          {...input}
          ref={ref}
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            onBlur?.();
          }}
          editable={!disabled}
          accessibilityLabel={spoken?.label ?? label}
          accessibilityHint={spokenHint(spoken?.error ?? error, help)}
          accessibilityState={{ disabled }}
          maxFontSizeMultiplier={INPUT_MAX_SCALE}
          cursorColor={colors.text}
          selectionColor={colors.you}
          style={[styles.input, inputText, { color: colors.text }]}
        />
      )}
    </FieldFrame>
  );
}

export interface ValueFieldProps extends FrameProps {
  /** What is chosen now, already formatted, or the sentence for "nothing yet". */
  value: string;
  /** For a value that carries the screen, such as a time. */
  prominent?: boolean;
  onPress?: () => void;
  ref?: Ref<ComponentRef<typeof View>>;
}

/** A field whose value is chosen somewhere else: on the map, in a time picker. */
export function ValueField({
  value,
  prominent = false,
  onPress,
  ref,
  loading = false,
  ...frame
}: ValueFieldProps) {
  const { t } = useTranslation('ui');
  const { pressed, focused, handlers } = usePressState();
  const text = loading ? t('loading.generic') : value;
  const disabled = frame.disabled === true;
  const spokenProps = {
    ref,
    accessibilityLabel: `${frame.label}, ${text}`,
    accessibilityHint: spokenHint(frame.error, frame.help),
    accessibilityState: { ...(disabled && { disabled }), busy: loading },
    style: styles.input,
  };
  const words = <AppText variant={prominent && !loading ? 'title' : 'body'}>{text}</AppText>;
  return (
    <FieldFrame {...frame} focused={focused || pressed}>
      {onPress ? (
        <Pressable
          {...handlers}
          {...spokenProps}
          accessibilityRole="button"
          disabled={disabled || loading}
          onPress={onPress}
        >
          {words}
        </Pressable>
      ) : (
        <View accessible {...spokenProps}>
          {words}
        </View>
      )}
    </FieldFrame>
  );
}

// A line height on an input cuts letters on iOS; the font's own is used there.
const INPUT_MAX_SCALE = maxScale('body');
const { lineHeight: _lineHeight, ...inputText } = TEXT_STYLES.body;

const styles = StyleSheet.create({
  value: { flexDirection: 'row', alignItems: 'center', gap: space.m, minHeight: layout.touchMin },
  grow: { flex: 1 },
  lines: { flexDirection: 'row', gap: space.l, height: FOCUSED_LINE },
  below: { marginTop: space.s },
  input: {
    minHeight: layout.touchMin,
    justifyContent: 'center',
    paddingHorizontal: 0,
    paddingVertical: space.s,
  },
});
