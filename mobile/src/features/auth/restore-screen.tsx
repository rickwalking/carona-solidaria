import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiProblem, problemMessageKey } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { formatDayAndMonth } from '@/lib/format';
import { restoreAccount } from '@/lib/session/account';
import { resolveSession } from '@/lib/session/boot';
import { AppText, OnlineSignpost, Screen } from '@/ui';

import { ContactRow } from './account-actions';
import { AccountMessages } from './account-messages';
import { SignOutAction } from './sign-out-action';
import { useProfile } from './use-profile';

/**
 * S-23. Until the erasure is due, the member can change their mind. After that the account only
 * waits to be erased, which also happens to a registration that nobody confirmed in time.
 */
export function RestoreScreen() {
  const { t } = useTranslation(['account', 'errors']);
  const { data: profile } = useProfile();
  const [openedAt] = useState(() => Date.now());
  const [tooLate, setTooLate] = useState(false);
  const { submit, isPending, error } = useIdempotentMutation((_: void, request) =>
    restoreAccount(request),
  );
  const restore = async () => {
    try {
      await submit();
    } catch (failure) {
      const slug = failure instanceof ApiProblem ? failure.slug : undefined;
      if (slug === 'restore-window-closed') setTooLate(true);
      // Another phone was faster.
      if (slug === 'deletion-not-requested') await resolveSession();
    }
  };
  const requested = profile?.deletion_requested_at;
  const due = profile?.purge_due_at;
  if (tooLate || (due && Date.parse(due) <= openedAt)) return <BeingErased />;
  const body =
    requested && due
      ? t('restore.bodyDates', {
          requested: formatDayAndMonth(new Date(requested)),
          due: formatDayAndMonth(new Date(due)),
        })
      : t('restore.body');
  return (
    <Screen
      title={t('restore.title')}
      message={<AccountMessages />}
      content={
        <>
          <AppText>{body}</AppText>
          <OnlineSignpost
            label={t('restore.action')}
            busy={isPending}
            error={error && t(problemMessageKey(error))}
            onPress={() => void restore()}
          />
          <ContactRow />
          <SignOutAction label={t('restore.keep')} />
        </>
      }
    />
  );
}

function BeingErased() {
  const { t } = useTranslation('account');
  return (
    <Screen
      title={t('erasing.title')}
      message={<AccountMessages />}
      content={
        <>
          <AppText>{t('erasing.body')}</AppText>
          <ContactRow />
          <SignOutAction />
        </>
      }
    />
  );
}
