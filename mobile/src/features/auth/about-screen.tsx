import { zodResolver } from '@hookform/resolvers/zod';
import { Redirect, useFocusEffect, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { Controller, useForm, type Control } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { ErrorText, Heading, Message, Signpost, space, TextField, useTextScale } from '@/ui';

import { aboutSchema, ageOf, MINIMUM_AGE, toIsoDate, type AboutForm } from './about-form';
import { NameField, PhoneField } from './contact-fields';
import { refuseUnderAge, useOnboardingDraft } from './onboarding-draft';
import { StepScreen } from './step-screen';

/** S-11, step 1 of 3. Nothing leaves the phone here. */
export function OnboardingAboutScreen() {
  const { t } = useTranslation('auth');
  const router = useRouter();
  const underAge = useOnboardingDraft((draft) => draft.underAge);
  const { control, handleSubmit, setError, formState } = useForm<AboutForm>({
    resolver: zodResolver(aboutSchema),
    defaultValues: useOnboardingDraft.getState().about,
    mode: 'onBlur',
  });
  const { errors, submitCount } = formState;

  // Step 3 sent the form and the API refused some of these fields.
  useFocusEffect(
    useCallback(() => {
      const { refused } = useOnboardingDraft.getState();
      refused.forEach((field, i) => setError(field, { type: 'api' }, { shouldFocus: i === 0 }));
      if (refused.length > 0) useOnboardingDraft.setState({ refused: [] });
    }, [setError]),
  );

  if (underAge) return <Redirect href="/onboarding/under-age" />;

  const goOn = handleSubmit((about) => {
    const birthDate = toIsoDate(about);
    if (birthDate !== null && ageOf(birthDate) < MINIMUM_AGE) {
      refuseUnderAge();
      return;
    }
    useOnboardingDraft.setState({ about });
    router.push('/onboarding/privacy');
  });

  const wrong = Object.keys(errors).length > 0;
  return (
    <StepScreen
      step={1}
      title={t('about.title')}
      message={wrong && submitCount > 0 && <Message kind="error">{t('about.checkFields')}</Message>}
    >
      <Controller
        control={control}
        name="name"
        render={({ field }) => <NameField field={field} invalid={errors.name !== undefined} />}
      />
      <Controller
        control={control}
        name="phone"
        render={({ field }) => (
          <PhoneField
            field={field}
            invalid={errors.phone !== undefined}
            help={t('about.phoneHelp')}
          />
        )}
      />
      <BirthDate
        control={control}
        error={(errors.day ?? errors.month ?? errors.year) && t('about.birthDateError')}
      />
      <Signpost label={t('continue')} onPress={() => void goOn()} />
    </StepScreen>
  );
}

const PARTS = [
  { name: 'day', inputMode: 'numeric', maxLength: 2 },
  { name: 'month', inputMode: 'numeric', maxLength: 2 },
  { name: 'year', inputMode: 'numeric', maxLength: 4 },
] as const;

/** Three number fields: a date wheel is hard to use. */
function BirthDate({ control, error }: { control: Control<AboutForm>; error: string | undefined }) {
  const { t } = useTranslation('auth');
  const { stacked } = useTextScale();
  return (
    <View style={styles.date}>
      <Heading>{t('about.birthDate')}</Heading>
      <View style={stacked ? styles.column : styles.parts}>
        {PARTS.map(({ name, ...input }) => (
          <Controller
            key={name}
            control={control}
            name={name}
            render={({ field: { ref, value, onChange, onBlur } }) => (
              <TextField
                ref={ref}
                label={t(`about.${name}`)}
                spoken={{ label: `${t('about.birthDate')}, ${t(`about.${name}`)}`, error }}
                value={value}
                onChangeText={(text) => onChange(text.replace(/\D/g, ''))}
                onBlur={onBlur}
                {...input}
                style={!stacked && styles.part}
              />
            )}
          />
        ))}
      </View>
      {error !== undefined && <ErrorText>{error}</ErrorText>}
    </View>
  );
}

const styles = StyleSheet.create({
  date: { gap: space.s },
  parts: { flexDirection: 'row', gap: space.l },
  part: { flex: 1 },
  column: { gap: space.l },
});
