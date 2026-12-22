import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { problemMessageKey } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { useMyRides } from '@/features/events';
import { deleteAccount } from '@/lib/session/account';
import { useSessionStore } from '@/lib/session/store';
import { AppText, ErrorText, LineAction, OnlineSignpost, Screen, Signpost } from '@/ui';

import { ridesToCancel } from './rides-to-cancel';
import { useGoBack } from './use-go-back';

/** S-65, for every member who can delete: from the profile, S-20 and S-21. */
export function DeleteAccountScreen() {
  const { t } = useTranslation('account');
  const goBack = useGoBack('/');
  const [sure, setSure] = useState(false);
  return (
    <Screen
      title={t('delete.action')}
      onBack={goBack}
      content={
        sure ? <Confirm onCancel={goBack} /> : <Consequences onContinue={() => setSure(true)} />
      }
    />
  );
}

function Consequences({ onContinue }: { onContinue: () => void }) {
  const { t } = useTranslation(['account', 'auth']);
  // Nobody else has rides, and the API would refuse to list them.
  const mayHaveRides = useSessionStore((state) => state.status === 'approved');
  return (
    <>
      <AppText>{t('delete.consequence')}</AppText>
      {mayHaveRides && <CancelledRides />}
      <AppText>{t('delete.restore')}</AppText>
      <Signpost label={t('auth:continue')} onPress={onContinue} />
    </>
  );
}

/** How many, once that is known. That they are cancelled is said in any case. */
function CancelledRides() {
  const { t } = useTranslation('account');
  const { data, isError } = useMyRides();
  if (data === undefined || isError) return <AppText>{t('delete.ridesUnknown')}</AppText>;
  const { arranged, unanswered } = ridesToCancel(data.items);
  return (
    <>
      <AppText>{t('delete.rides', { count: arranged })}</AppText>
      {unanswered && <AppText>{t('delete.unanswered')}</AppText>}
    </>
  );
}

function Confirm({ onCancel }: { onCancel: () => void }) {
  const { t } = useTranslation(['account', 'errors']);
  const { submit, isPending, error } = useIdempotentMutation((_: void, request) =>
    deleteAccount(request),
  );
  return (
    <>
      <ErrorText>{t('delete.consequence')}</ErrorText>
      <AppText>{t('delete.restore')}</AppText>
      <OnlineSignpost
        label={t('delete.action')}
        busy={isPending}
        error={error && t(problemMessageKey(error))}
        onPress={() => void submit().catch(() => undefined)}
      />
      {!isPending && <LineAction label={t('delete.cancel')} onPress={onCancel} />}
    </>
  );
}
