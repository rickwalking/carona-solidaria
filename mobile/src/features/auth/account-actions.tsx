import { useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, View } from 'react-native';

import { useConfigStore } from '@/lib/config/app-config';
import { LineAction, space, TextRow } from '@/ui';

import { SignOutAction } from './sign-out-action';

/** The church's public channel. The address appears if the phone has no app for it. */
export function ContactRow({ label }: { label?: string }) {
  const { t } = useTranslation('account');
  const contact = useConfigStore((state) => state.config?.support_contact);
  const [failed, setFailed] = useState(false);
  // Only a link that leads to a person or a page, whatever the configuration says.
  if (contact === undefined || !/^(mailto:|tel:|https:\/\/)/i.test(contact)) return null;
  return (
    <TextRow
      label={label ?? t('contact')}
      {...(failed && { detail: contact.replace(/^(mailto:|tel:|https:\/\/)/i, '') })}
      onPress={() => void Linking.openURL(contact).catch(() => setFailed(true))}
    />
  );
}

interface AccountActionsProps {
  deleteLabel?: string;
  /** Between the contact and "Sair". Gone once the member signs out, which can take seconds. */
  children?: ReactNode;
}

/** Contact, "Sair" and the way to the deletion (S-65), below what the screen says. */
export function AccountActions({ deleteLabel, children }: AccountActionsProps) {
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const openDeletion = () => router.push('/(pending)/delete-account');
  return (
    <View style={styles.actions}>
      <ContactRow />
      {!leaving && children}
      <View style={styles.links}>
        <SignOutAction onLeave={() => setLeaving(true)} />
        {deleteLabel !== undefined && (
          <LineAction quiet label={deleteLabel} onPress={openDeletion} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { gap: space.l },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.xxl, rowGap: space.s },
});
