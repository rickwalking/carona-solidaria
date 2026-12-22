import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { formatTime } from '@/lib/format';
import { ErrorText, Heading, LineAction, space, TextField, useTextScale, ValueField } from '@/ui';

import type { TypedTime } from './departure';

interface TimeFieldProps {
  value: TypedTime;
  onChange: (value: TypedTime) => void;
  /** What the typed time means. Null: nothing yet. */
  time: Date | null;
  error: string | null;
}

const PARTS = [
  { name: 'hour', inputMode: 'numeric', maxLength: 2 },
  { name: 'minute', inputMode: 'numeric', maxLength: 2 },
] as const;

/** When the ride leaves. Two number fields: a wheel is hard to use. */
export function TimeField({ value, onChange, time, error }: TimeFieldProps) {
  const { t } = useTranslation('rides');
  const { stacked } = useTextScale();
  const [changing, setChanging] = useState(false);
  const [left, setLeft] = useState(false);
  const label = t('offerForm.time');
  if (!changing) {
    return (
      <ValueField
        label={label}
        value={time === null ? '' : formatTime(time)}
        prominent
        error={error}
        trailing={
          <LineAction
            label={t('offerForm.change')}
            accessibilityLabel={t('offerForm.changeTime')}
            onPress={() => setChanging(true)}
          />
        }
      />
    );
  }
  const shown = left || error === null ? error : null;
  return (
    <View style={{ gap: space.s }}>
      <Heading>{label}</Heading>
      <View style={stacked ? styles.column : styles.parts}>
        {PARTS.map(({ name: part, ...input }) => (
          <TextField
            key={part}
            label={t(`offerForm.${part}`)}
            spoken={{ label: `${label}, ${t(`offerForm.${part}`)}`, error: shown ?? undefined }}
            value={value[part]}
            onChangeText={(text) => onChange({ ...value, [part]: text.replace(/\D/g, '') })}
            onBlur={() => setLeft(true)}
            {...input}
            style={!stacked && styles.part}
          />
        ))}
      </View>
      {shown !== null && <ErrorText>{shown}</ErrorText>}
    </View>
  );
}

const styles = StyleSheet.create({
  parts: { flexDirection: 'row', gap: space.l },
  part: { flex: 1 },
  column: { gap: space.l },
});
