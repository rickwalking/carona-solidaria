import type { ControllerRenderProps } from 'react-hook-form';
import { useTranslation } from 'react-i18next';

import { TextField } from '@/ui';

import { maskPhone } from './about-form';

interface ContactFieldProps {
  field: Pick<ControllerRenderProps, 'ref' | 'onChange' | 'onBlur'> & { value: string };
  invalid: boolean;
  help?: string;
}

/** Which keyboard opens, and what the phone may fill in. */
const NAME_INPUT = { autoComplete: 'name', textContentType: 'name' } as const;
const PHONE_INPUT = {
  inputMode: 'tel',
  autoComplete: 'tel',
  textContentType: 'telephoneNumber',
} as const;

/** The name, in onboarding (S-11) and in the profile (S-64). */
export function NameField({ field, invalid, help }: ContactFieldProps) {
  const { t } = useTranslation('auth');
  const { ref, value, onChange, onBlur } = field;
  return (
    <TextField
      ref={ref}
      label={t('about.name')}
      help={help}
      value={value}
      onChangeText={onChange}
      onBlur={onBlur}
      error={invalid ? t('about.nameError') : null}
      {...NAME_INPUT}
    />
  );
}

/** The phone, typed and shown as "(11) 98765-4321". */
export function PhoneField({ field, invalid, help }: ContactFieldProps) {
  const { t } = useTranslation('auth');
  const { ref, value, onChange, onBlur } = field;
  return (
    <TextField
      ref={ref}
      label={t('about.phone')}
      help={help}
      value={value}
      onChangeText={(text) => onChange(maskPhone(text))}
      onBlur={onBlur}
      error={invalid ? t('about.phoneError') : null}
      {...PHONE_INPUT}
    />
  );
}
