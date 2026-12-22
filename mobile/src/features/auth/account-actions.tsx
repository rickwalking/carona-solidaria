import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, View } from 'react-native';

import { problemMessageKey } from '@/api/problem';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';
import { useConfigStore } from '@/lib/config/app-config';
import { deleteAccount } from '@/lib/session/account';
import { AppText, LineAction, OnlineLineAction, OnlineSignpost, space, TextRow } from '@/ui';

import { SignOutAction } from './sign-out-action';

/** The church's public channel. The address appears if the phone has no app for it. */
export function ContactRow() {
  const { t } = useTranslation('account');
  const contact = useConfigStore((state) => state.config?.support_contact);
  const [failed, setFailed] = useState(false);
  // Only a link that leads to a person or a page, whatever the configuration says.
  if (contact === undefined || !/^(mailto:|tel:|https:\/\/)/i.test(contact)) return null;
  return (
    <TextRow
      label={t('contact')}
      {...(failed && { detail: contact.replace(/^(mailto:|tel:|https:\/\/)/i, '') })}
      onPress={() => void Linking.openURL(contact).catch(() => setFailed(true))}
    />
  );
}

/** Contact, "Sair" and the deletion, below what the screen says. */
export function AccountActions({ deleteLabel }: { deleteLabel?: string }) {
  const [confirming, setConfirming] = useState(false);
  if (confirming && deleteLabel !== undefined) {
    return <DeleteConfirmation onCancel={() => setConfirming(false)} />;
  }
  return (
    <View style={styles.actions}>
      <ContactRow />
      <View style={styles.links}>
        <SignOutAction />
        {deleteLabel !== undefined && (
          <OnlineLineAction quiet label={deleteLabel} onPress={() => setConfirming(true)} />
        )}
      </View>
    </View>
  );
}

/** The second step of S-65, on the same screen: the consequence, then the action. */
function DeleteConfirmation({ onCancel }: { onCancel: () => void }) {
  const { t } = useTranslation(['account', 'errors']);
  const { submit, isPending, error } = useIdempotentMutation((_: void, request) =>
    deleteAccount(request),
  );
  return (
    <View style={styles.actions}>
      <AppText variant="strong" accessibilityRole="alert">
        {t('delete.consequence')}
      </AppText>
      <AppText>{t('delete.restore')}</AppText>
      <OnlineSignpost
        label={t('delete.action')}
        busy={isPending}
        error={error && t(problemMessageKey(error))}
        onPress={() => void submit().catch(() => undefined)}
      />
      {!isPending && <LineAction label={t('delete.cancel')} onPress={onCancel} />}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { gap: space.l },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xxl, rowGap: space.s },
});
