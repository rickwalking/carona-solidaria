import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { updateMe } from '@/api/generated/endpoints/me/me';
import type { MemberRead, MemberUpdate } from '@/api/generated/model';
import { ApiProblem, problemMessageKey } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import {
  contactFields,
  maskPhone,
  NameField,
  PhoneField,
  refusedFields,
  toApiPhone,
} from '@/features/auth';
import { resolveSession } from '@/lib/session/boot';
import { Message, OnlineSignpost, Screen } from '@/ui';

import { currentMember, updateProfile } from './profile-cache';
import { ProfileOffline, WithProfile } from './profile-state';
import { useGoBack } from './use-go-back';

const schema = z.object(contactFields);
type ContactForm = z.infer<typeof schema>;

/** S-64 */
export function EditProfileScreen() {
  const { t } = useTranslation('profile');
  return (
    <Screen
      title={t('edit.title')}
      onBack={useGoBack()}
      message={<ProfileOffline />}
      content={<WithProfile>{(profile) => <Form profile={profile} />}</WithProfile>}
    />
  );
}

function Form({ profile }: { profile: MemberRead }) {
  const { t } = useTranslation(['profile', 'auth', 'errors']);
  const { control, handleSubmit, setError, formState } = useForm<ContactForm>({
    resolver: zodResolver(schema),
    defaultValues: { name: profile.name ?? '', phone: maskPhone(profile.phone ?? '') },
    mode: 'onBlur',
  });
  const { errors, submitCount } = formState;
  const wrong = submitCount > 0 && Object.keys(errors).length > 0;
  const { submit, isPending, error } = useIdempotentMutation(
    (body: MemberUpdate, request) => updateMe(body, request),
    // The body is personal data: nothing keeps it after the answer.
    { gcTime: 0 },
  );
  const [refused, setRefused] = useState(false);
  const [saved, setSaved] = useState(false);
  /** Sent without a clear answer. The API may have it, so `profile` no longer says what is new. */
  const [unsure, setUnsure] = useState<MemberUpdate>({});
  const forgetSaved = () => setSaved(false);

  const save = handleSubmit(async ({ name, phone }) => {
    setSaved(false);
    setRefused(false);
    const member = currentMember();
    const changes: MemberUpdate = {
      ...((name !== profile.name || 'name' in unsure) && { name }),
      ...((toApiPhone(phone) !== profile.phone || 'phone' in unsure) && {
        phone: toApiPhone(phone),
      }),
    };
    if (Object.keys(changes).length > 0) {
      setUnsure(changes);
      try {
        const answer = await submit(changes);
        setUnsure({});
        updateProfile(member, () => answer);
      } catch (failure) {
        showFailure(failure);
        return;
      }
      // An older answer may still be on its way.
      void resolveSession();
    }
    setSaved(true);
  });

  function showFailure(failure: unknown): void {
    if (!(failure instanceof ApiProblem)) return;
    // Another phone changed the account: the session finds out where the member belongs.
    if (failure.status === 409) void resolveSession();
    const fields = failure.status === 422 ? refusedFields(failure.errors) : [];
    const mine = fields.filter((field) => field === 'name' || field === 'phone');
    if (mine.length === 0) return;
    mine.forEach((field, i) => setError(field, { type: 'api' }, { shouldFocus: i === 0 }));
    setRefused(true);
  }

  return (
    <>
      {wrong && <Message kind="error">{t('auth:about.checkFields')}</Message>}
      {saved && !wrong && (
        <Message kind="success" onDismiss={forgetSaved}>
          {t('edit.saved')}
        </Message>
      )}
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
            help={t('edit.phoneHelp')}
          />
        )}
      />
      <OnlineSignpost
        label={t('edit.submit')}
        busy={isPending}
        error={error && !refused && !saved ? t(problemMessageKey(error)) : null}
        onPress={() => void save()}
      />
    </>
  );
}
