import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import type { RevealToDriver } from '@/api/generated/model';
import { formatPhone, speakPhone } from '@/lib/format';
import type { Point } from '@/lib/location';
import { AppText, ErrorText, LineAction, MeetingMap, space, useTextScale } from '@/ui';

import { callAddress, chatAddress, Revealed, useOpenAddress } from './contact';

/** The way there, on both platforms (CS-003 plan section 7.2): the phone opens its maps app. */
const directionsUrl = ({ lat, lng }: Point) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

interface PassengerContactProps {
  bookingId: string;
  name: string;
  open: boolean;
}

/**
 * The phone and the exact meeting point of a confirmed passenger, for their driver only. In
 * memory like every contact: no part of it goes into a route, a report or the storage.
 */
export function PassengerContact({ bookingId, name, open }: PassengerContactProps) {
  return (
    <Revealed bookingId={bookingId} open={open}>
      {(contact) => contact.role === 'driver' && <Contact contact={contact} name={name} />}
    </Revealed>
  );
}

function Contact({ contact, name }: { contact: RevealToDriver; name: string }) {
  const { t } = useTranslation('rides');
  const { stacked } = useTextScale();
  const { open, failed } = useOpenAddress();
  const { phone, pickup_point: point } = contact;
  const actions = [
    {
      label: t('manage.openMap'),
      address: directionsUrl(point),
      onFailure: t('manage.mapFailed'),
    },
    {
      label: t('booking.call'),
      address: callAddress(phone),
      onFailure: t('booking.openFailed'),
    },
    {
      label: t('booking.whatsapp'),
      address: chatAddress(phone),
      onFailure: t('booking.openFailed'),
    },
  ];
  return (
    <View style={{ gap: space.m }}>
      <AppText variant="head" accessibilityLabel={speakPhone(phone)}>
        {formatPhone(phone)}
      </AppText>
      <MeetingMap point={point} label={t('manage.meetingPoint')} />
      {failed !== null && <ErrorText>{failed}</ErrorText>}
      <View style={stacked ? styles.column : styles.beside}>
        {actions.map(({ label, address, onFailure }) => (
          <LineAction
            key={label}
            role="link"
            label={label}
            accessibilityLabel={t('manage.actionFor', { action: label, name })}
            onPress={() => void open(address, onFailure)}
          />
        ))}
      </View>
      <AppText>{t('booking.until')}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  beside: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: space.m },
  column: { gap: space.m },
});
