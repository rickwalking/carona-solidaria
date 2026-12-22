import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, View } from 'react-native';

import type { RevealRead, RevealToPassenger } from '@/api/generated/model';
import { loadProblemKey } from '@/api/problem';
import { formatPhone, speakPhone } from '@/lib/format';
import { useOnline } from '@/lib/query/online';
import {
  AppText,
  ErrorText,
  Heading,
  LineAction,
  Loading,
  Signpost,
  space,
  useTextScale,
} from '@/ui';

import { useReveal } from './queries';

interface RevealedProps {
  bookingId: string;
  /** The ride is confirmed and its time has not passed. */
  open: boolean;
  children: (contact: RevealRead) => ReactNode;
}

/** What a confirmed ride reveals (EC-T5): memory only, gone with the booking, the event or the session. */
export function Revealed({ bookingId, open, children }: RevealedProps) {
  const { t } = useTranslation(['rides', 'errors', 'ui']);
  const online = useOnline();
  const { data, isHidden, error, refetch } = useReveal(bookingId, open);
  if (!open) return null;
  if (!online) return <AppText variant="strong">{t('rides:booking.contactOffline')}</AppText>;
  if (data) return children(data);
  if (!error) return <Loading />;
  return (
    <View>
      <ErrorText>{t(isHidden ? 'rides:booking.contactGone' : loadProblemKey(error))}</ErrorText>
      <LineAction label={t('ui:retry')} onPress={() => void refetch()} />
    </View>
  );
}

const WHATSAPP = 'https://wa.me/';

export const callAddress = (phone: string) => `tel:${phone}`;
export const chatAddress = (phone: string) => WHATSAPP + phone.replace(/\D/g, '');

/**
 * Hands an address to the app that opens it. What the phone says when it fails is dropped: its
 * text has the whole address, so a number or a place.
 */
export function useOpenAddress() {
  const [failed, setFailed] = useState<string | null>(null);
  const open = async (address: string, onFailure: string) => {
    setFailed(null);
    await Linking.openURL(address).catch(() => setFailed(onFailure));
  };
  return { open, failed };
}

/** The driver's contact, for a passenger. */
export function DriverContact({ bookingId, open }: Omit<RevealedProps, 'children'>) {
  return (
    <Revealed bookingId={bookingId} open={open}>
      {(contact) => contact.role === 'passenger' && <Driver contact={contact} />}
    </Revealed>
  );
}

function Driver({ contact }: { contact: RevealToPassenger }) {
  const { t } = useTranslation('rides');
  const { stacked } = useTextScale();
  const { open, failed } = useOpenAddress();
  const { name, phone, vehicle_description: car } = contact;
  const go = (address: string) => void open(address, t('booking.openFailed'));
  return (
    <View style={{ gap: space.m }}>
      <View>
        <Heading>{name}</Heading>
        <AppText variant="head" accessibilityLabel={speakPhone(phone)}>
          {formatPhone(phone)}
        </AppText>
        <AppText>{car}</AppText>
      </View>
      {failed !== null && <ErrorText>{failed}</ErrorText>}
      <View style={!stacked && styles.beside}>
        <Signpost
          label={t('booking.call')}
          onPress={() => go(callAddress(phone))}
          style={!stacked && styles.grow}
        />
        <LineAction
          role="link"
          label={t('booking.whatsapp')}
          onPress={() => go(chatAddress(phone))}
        />
      </View>
      <AppText>{t('booking.until')}</AppText>
    </View>
  );
}

/**
 * Only the two ways to reach the driver, next to the way to the booking: that page has the number,
 * and says what is wrong when there is none.
 */
export function ReachDriver({ bookingId, open }: Omit<RevealedProps, 'children'>) {
  const { t } = useTranslation('rides');
  const online = useOnline();
  const { data } = useReveal(bookingId, open);
  const { open: go, failed } = useOpenAddress();
  if (!open) return null;
  if (!online) return <AppText color="onHeader">{t('booking.contactOffline')}</AppText>;
  if (data?.role !== 'passenger') return null;
  const onFailure = t('next.openFailed');
  return (
    <>
      <LineAction
        role="link"
        label={t('booking.call')}
        accessibilityLabel={t('manage.actionFor', { action: t('booking.call'), name: data.name })}
        onPress={() => void go(callAddress(data.phone), onFailure)}
      />
      <LineAction
        role="link"
        label={t('booking.whatsapp')}
        accessibilityLabel={t('manage.actionFor', {
          action: t('booking.whatsapp'),
          name: data.name,
        })}
        onPress={() => void go(chatAddress(data.phone), onFailure)}
      />
      {failed !== null && <ErrorText>{failed}</ErrorText>}
    </>
  );
}

const styles = StyleSheet.create({
  beside: { flexDirection: 'row', alignItems: 'center', gap: space.xl },
  grow: { flex: 1 },
});
