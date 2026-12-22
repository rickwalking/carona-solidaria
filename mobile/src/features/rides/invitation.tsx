import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { acceptBooking, declineBooking } from '@/api/generated/endpoints';
import type { BookingRead } from '@/api/generated/model';
import { problemMessageKey } from '@/api/problem';
import { track } from '@/lib/analytics';
import { askForNotificationsAfterRide } from '@/lib/notifications';
import { AppText, Heading, Notice, OnlineLineAction, OnlineSignpost, space } from '@/ui';

import { useFacts } from './facts';
import { useDriverName } from './offer-row';
import { useKeepBooking, useRideAction } from './queries';
import { departureOf } from './ride';
import { useYou } from './use-you';
import { WayBack } from './way-back';

interface InvitationProps {
  booking: BookingRead;
  onAccepted?: (booking: BookingRead) => void;
}

/** A driver offers me a seat. Accepting shows them my contact, so the notice comes first. */
export function Invitation({ booking, onAccepted }: InvitationProps) {
  const { t } = useTranslation(['rides', 'errors']);
  const you = useYou();
  const facts = useFacts();
  const name = useDriverName()(booking.counterpart);
  const keep = useKeepBooking();
  const answered = (decision: 'accepted' | 'declined', answer: BookingRead) => {
    keep(answer);
    track('booking_decided', { decision, initiated_by: 'driver' });
  };
  const accept = useRideAction(
    (_: void, request) => acceptBooking(booking.id, request),
    (answer) => {
      answered('accepted', answer);
      onAccepted?.(answer);
      void askForNotificationsAfterRide();
    },
  );
  const decline = useRideAction(
    (_: void, request) => declineBooking(booking.id, request),
    (answer) => answered('declined', answer),
  );
  const declineError = decline.error && t(problemMessageKey(decline.error, 'ride'));
  return (
    <View style={{ gap: space.m }}>
      <Heading>
        {t('rides:invitation.heading', {
          name,
          direction: t(`rides:invitation.direction.${booking.direction}`),
        })}
      </Heading>
      <View>
        <AppText>{facts(booking.direction, departureOf(booking)).join(' · ')}</AppText>
        <WayBack direction={booking.direction} />
      </View>
      <Notice you={you} other={{ tile: booking.counterpart.tile, name }}>
        {t('rides:privacyAccept')}
      </Notice>
      <OnlineSignpost
        label={t('rides:invitation.accept')}
        busy={accept.busy}
        error={accept.error && t(problemMessageKey(accept.error, 'ride'))}
        onPress={() => {
          if (!decline.busy) void accept.run();
        }}
      />
      {!accept.busy && (
        <OnlineLineAction
          label={t('rides:invitation.decline')}
          busy={decline.busy}
          error={declineError}
          onPress={() => void decline.run()}
        />
      )}
    </View>
  );
}
