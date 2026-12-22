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
import { layout, space } from '../theme/theme';
import { CutSurface } from './drawing';
import { Icon } from './icon';
import { ErrorText } from './signpost';
import { AppText } from './text';

interface CounterProps {
  label: string;
  /** Under the label: "contando você". */
  help?: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** Read out after a change, for example the new count of the car. */
  announce?: (value: number) => string;
  error?: string | null | undefined;
  style?: StyleProp<ViewStyle>;
}

/** Two keys with the value between them. A screen reader gets one adjustable element. */
export function Counter({
  label,
  help,
  value,
  min,
  max,
  onChange,
  announce,
  error,
  style,
}: CounterProps) {
  const { t } = useTranslation('ui');
  const change = (step: 1 | -1) => {
    const next = value + step;
    if (next < min || next > max) return;
    onChange(next);
    if (announce) AccessibilityInfo.announceForAccessibility(announce(next));
  };
  const spoken =
    value <= min
      ? t('counter.minimum', { value })
      : value >= max
        ? t('counter.maximum', { value })
        : String(value);
  const actions = [
    { name: 'increment', label: t('counter.more') },
    { name: 'decrement', label: t('counter.less') },
  ];
  return (
    <View style={style}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityHint={help}
        accessibilityValue={{ text: spoken }}
        accessibilityActions={actions}
        onAccessibilityAction={({ nativeEvent }) =>
          change(nativeEvent.actionName === 'increment' ? 1 : -1)
        }
      >
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <AppText variant="strong">{label}</AppText>
          {help !== undefined && <AppText>{help}</AppText>}
          <View style={styles.keys}>
            <Key kind="less" enabled={value > min} onPress={() => change(-1)} />
            <AppText variant="title" style={styles.value}>
              {value}
            </AppText>
            <Key kind="more" enabled={value < max} onPress={() => change(1)} />
          </View>
        </View>
      </View>
      {error != null && <ErrorText style={styles.error}>{error}</ErrorText>}
    </View>
  );
}

interface KeyProps {
  kind: 'less' | 'more';
  enabled: boolean;
  onPress: () => void;
}

function Key({ kind, enabled, onPress }: KeyProps) {
  const { t } = useTranslation('ui');
  const { pressed, focused, handlers } = usePressState();
  const less = kind === 'less';
  return (
    <Pressable
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={t(less ? 'counter.less' : 'counter.more')}
      disabled={!enabled}
      onPress={onPress}
      style={styles.key}
    >
      {enabled ? (
        <>
          <CutSurface
            shape="block"
            seed={`key-${kind}`}
            color="action"
            carve="onAction"
            pressed={pressed}
            focused={focused}
          />
          <Icon name={less ? 'minus' : 'plus'} color="onAction" />
        </>
      ) : (
        <Icon name={less ? 'minusOff' : 'plusOff'} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  keys: { flexDirection: 'row', alignItems: 'center', gap: space.s, marginTop: space.s },
  key: {
    minWidth: layout.touchMin,
    minHeight: layout.touchMin,
    alignItems: 'center',
    justifyContent: 'center',
  },
  value: { minWidth: 36, textAlign: 'center' },
  error: { marginTop: space.s },
});
