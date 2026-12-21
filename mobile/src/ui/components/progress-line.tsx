import { StyleSheet, View } from 'react-native';

import { useTextScale } from '../theme/context';
import { space } from '../theme/theme';
import { Rule } from './drawing';
import { AppText } from './text';

interface ProgressStep {
  label: string;
  /** When it happened. */
  detail?: string;
}

interface ProgressLineProps {
  steps: readonly ProgressStep[];
  /** Index of the step that holds now. */
  current: number;
}

const INKED = 7;
const AHEAD = 2;

/** One cut line, inked as far as things have come, with the steps in words below. */
export function ProgressLine({ steps, current }: ProgressLineProps) {
  const { stacked } = useTextScale();
  const done = (current + 1) / steps.length;
  return (
    <View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.line}
      >
        <Rule seed="ahead" thickness={AHEAD} />
        <View style={[styles.done, { width: `${Math.min(1, done) * 100}%` }]}>
          <Rule seed="done" thickness={INKED} />
        </View>
      </View>
      <View style={stacked ? styles.column : styles.steps}>
        {steps.map(({ label, detail }, i) => (
          <View
            key={label}
            accessible
            accessibilityState={{ selected: i === current }}
            style={!stacked && styles.step}
          >
            <AppText variant={i === current ? 'strong' : 'body'}>{label}</AppText>
            {detail !== undefined && <AppText>{detail}</AppText>}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { height: INKED, justifyContent: 'center' },
  done: { position: 'absolute', left: 0, top: 0 },
  steps: { flexDirection: 'row', gap: space.s, marginTop: space.s },
  step: { flex: 1 },
  column: { gap: space.s, marginTop: space.s },
});
