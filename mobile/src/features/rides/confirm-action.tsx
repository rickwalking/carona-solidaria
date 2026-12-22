import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AppText, LineAction, OnlineLineAction, OnlineSignpost, space } from '@/ui';

interface ConfirmActionProps {
  label: string;
  /** Whom it is about, where the same action stands on a screen more than once. */
  about?: string;
  /** What happens to me and to the other person. */
  consequence: string;
  /** Of the second step, when it says more than the first. */
  confirmLabel?: string;
  /** The way out, when nothing is cancelled. */
  keepLabel?: string;
  /** In bold: a reason to think twice. */
  warning?: string | null;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
}

/** Something that cannot be undone: the consequence comes first, on the same screen. */
export function ConfirmAction({
  label,
  about,
  consequence,
  confirmLabel,
  keepLabel,
  warning,
  busy,
  error,
  onConfirm,
}: ConfirmActionProps) {
  const { t } = useTranslation('rides');
  const [asking, setAsking] = useState(false);
  const spoken = about !== undefined && {
    accessibilityLabel: t('manage.actionFor', { action: label, name: about }),
  };
  if (!asking) {
    return <OnlineLineAction quiet label={label} {...spoken} onPress={() => setAsking(true)} />;
  }
  return (
    <View style={{ gap: space.m }}>
      <AppText accessibilityRole="alert">{consequence}</AppText>
      {warning != null && <AppText variant="strong">{warning}</AppText>}
      <OnlineSignpost
        label={confirmLabel ?? label}
        busy={busy}
        error={error}
        {...(confirmLabel === undefined && spoken)}
        onPress={onConfirm}
      />
      {!busy && (
        <LineAction label={keepLabel ?? t('confirm.keep')} onPress={() => setAsking(false)} />
      )}
    </View>
  );
}
