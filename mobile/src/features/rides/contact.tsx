import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, StyleSheet, View } from 'react-native';

import type { RevealToPassenger } from '@/api/generated/model';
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

interface ContactProps {
  bookingId: string;
  /** The ride is confirmed and its time has not passed. */
  open: boolean;
}

/** The driver's contact (EC-T5): memory only, gone with the booking, the event or the session. */
export function Contact({ bookingId, open }: ContactProps) {
  const { t } = useTranslation(['rides', 'errors', 'ui']);
  const online = useOnline();
  const { data, isHidden, error, refetch } = useReveal(bookingId, open);
  if (!open) return null;
  if (!online) return <AppText variant="strong">{t('rides:booking.contactOffline')}</AppText>;
  if (data?.role === 'passenger') return <Reveal contact={data} />;
  if (!error) return <Loading />;
  return (
    <View>
      <ErrorText>{t(isHidden ? 'rides:booking.contactGone' : loadProblemKey(error))}</ErrorText>
      <LineAction label={t('ui:retry')} onPress={() => void refetch()} />
    </View>
  );
}

const WHATSAPP = 'https://wa.me/';

function Reveal({ contact }: { contact: RevealToPassenger }) {
  const { t } = useTranslation('rides');
  const { stacked } = useTextScale();
  const [failed, setFailed] = useState(false);
  const { name, phone, vehicle_description: car } = contact;
  const open = async (address: string) => {
    setFailed(false);
    await Linking.openURL(address).catch(() => setFailed(true));
  };
  return (
    <View style={{ gap: space.m }}>
      <View>
        <Heading>{name}</Heading>
        <AppText variant="head" accessibilityLabel={speakPhone(phone)}>
          {formatPhone(phone)}
        </AppText>
        <AppText>{car}</AppText>
      </View>
      {failed && <ErrorText>{t('booking.openFailed')}</ErrorText>}
      <View style={!stacked && styles.beside}>
        <Signpost
          label={t('booking.call')}
          onPress={() => void open(`tel:${phone}`)}
          style={!stacked && styles.grow}
        />
        <LineAction
          role="link"
          label={t('booking.whatsapp')}
          onPress={() => void open(WHATSAPP + phone.replace(/\D/g, ''))}
        />
      </View>
      <AppText>{t('booking.until')}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  beside: { flexDirection: 'row', alignItems: 'center', gap: space.xl },
  grow: { flex: 1 },
});
