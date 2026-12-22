import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText, LineAction, OnlineLineAction, OnlineSignpost, space } from '@/ui';

interface ConfirmActionProps {
  label: string;
  /** What happens to me and to the other person. */
  consequence: string;
  /** In bold: a reason to think twice. */
  warning?: string | null;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
}

/** Something that cannot be undone: the consequence comes first, on the same screen. */
export function ConfirmAction({
  label,
  consequence,
  warning,
  busy,
  error,
  onConfirm,
}: ConfirmActionProps) {
  const { t } = useTranslation('rides');
  const [asking, setAsking] = useState(false);
  if (!asking) return <OnlineLineAction quiet label={label} onPress={() => setAsking(true)} />;
  return (
    <View style={{ gap: space.m }}>
      <AppText accessibilityRole="alert">{consequence}</AppText>
      {warning != null && <AppText variant="strong">{warning}</AppText>}
      <OnlineSignpost label={label} busy={busy} error={error} onPress={onConfirm} />
      {!busy && <LineAction label={t('confirm.keep')} onPress={() => setAsking(false)} />}
    </View>
  );
}
