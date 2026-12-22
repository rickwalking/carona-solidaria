import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View, type TextInput } from 'react-native';

import { formatTime } from '@/lib/format';
import { ErrorText, Heading, LineAction, space, TextField, useTextScale, ValueField } from '@/ui';

import type { TypedTime } from './departure';

interface TimeFieldProps {
  value: TypedTime;
  onChange: (value: TypedTime) => void;
  /** What the typed time means. Null: nothing yet. */
  time: Date | null;
  error: string | null;
  /** The form was sent, so the error shows even while the field has the focus. */
  tried: boolean;
}

const PARTS = [
  { name: 'hour', inputMode: 'numeric', maxLength: 2 },
  { name: 'minute', inputMode: 'numeric', maxLength: 2 },
] as const;

const FIRST = PARTS[0].name;

/** When the ride leaves. Two number fields: a wheel is hard to use. */
export function TimeField({ value, onChange, time, error, tried }: TimeFieldProps) {
  const { t } = useTranslation('rides');
  const { stacked } = useTextScale();
  const [changing, setChanging] = useState(false);
  const [left, setLeft] = useState(false);
  const hour = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    // "Mudar" is gone, and the focus of a screen reader with it.
    if (changing) hour.current?.focus();
  }, [changing]);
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
  const shown = left || tried ? error : null;
  return (
    <View style={{ gap: space.s }}>
      <Heading>{label}</Heading>
      <View style={stacked ? styles.column : styles.parts}>
        {PARTS.map(({ name: part, ...input }) => (
          <TextField
            key={part}
            {...(part === FIRST && { ref: hour })}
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
