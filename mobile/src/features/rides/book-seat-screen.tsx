import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { requestSeat } from '@/api/generated/endpoints';
import type { BookingCreate, Direction, NearbyOfferPublic } from '@/api/generated/model';
import { NetworkError, problemMessageKey } from '@/api/problem';
import { seatsBucket, track } from '@/lib/analytics';
import { askForNotificationsAfterRide } from '@/lib/notifications';
import type { Point } from '@/lib/location';
import type { CachedEvent } from '@/lib/query/persistence';
import { AppText, HalfFigure, layout, Notice, OfflineMessage, OnlineSignpost, Screen } from '@/ui';

import { DirectionField, useTakenReasons } from './direction-field';
import { useLeaves, useWhen } from './facts';
import { NoOffer, useOffer } from './offer-screen';
import { useDriverName } from './offer-row';
import { PeopleFields, totalOf } from './people';
import { PlaceField } from './place-field';
import { useKeepBooking, useRideAction, useRidesOf } from './queries';
import { departureOf, directionsFor } from './ride';
import { SENT, toBooking } from './routes';
import { useYou } from './use-you';
import { WayBack } from './way-back';

/** S-34 */
export function BookSeatScreen() {
  const { offer, event, ...state } = useOffer();
  if (!offer || !event) return <NoOffer {...state} />;
  return <BookForm offer={offer} event={event} onBack={state.onBack} />;
}

interface BookFormProps {
  offer: NearbyOfferPublic;
  event: CachedEvent;
  onBack: () => void;
}

function BookForm({ offer, event, onBack }: BookFormProps) {
  const { t } = useTranslation(['rides', 'errors']);
  const router = useRouter();
  const you = useYou();
  const name = useDriverName()(offer.driver);
  const leaves = useLeaves();
  const when = useWhen(event);
  const keep = useKeepBooking();
  const choice = directionsFor(offer.direction, useRidesOf(event.id));
  const [chosen, setChosen] = useState<Direction | null>(null);
  const [people, setPeople] = useState({ adults: 1, children: 0 });
  const [pickup, setPickup] = useState<Point | null>(null);
  const seats = totalOf(people);
  // Never another way than the one I chose or sent, also when it is taken meanwhile: a second
  // try after a lost answer would ask for something else.
  const direction = chosen ?? choice.initial;
  const reasons = useTakenReasons(choice);
  const taken = direction === null ? Object.values(reasons)[0] : reasons[direction];
  const isTaken = direction === null || taken !== undefined;
  const isTooMany = seats > offer.seats_left;
  const reason = isTooMany ? t('rides:people.full', { count: offer.seats_left }) : taken;

  const { run, busy, error } = useRideAction(
    (body: BookingCreate, request) => requestSeat(offer.id, body, request),
    (booking) => {
      keep(booking);
      track('seat_request_sent', {
        direction: booking.direction,
        seats_bucket: seatsBucket(seats),
        with_minors: people.children > 0,
      });
      router.replace(toBooking(booking.id, SENT));
      void askForNotificationsAfterRide();
    },
  );
  // The answer was lost, and the rides say now that it was done after all. A refusal stays.
  const isMade = isTaken && error instanceof NetworkError;
  const send = () => {
    if (direction === null || isTaken || isTooMany) return;
    setChosen(direction);
    void run({
      direction,
      seats,
      accompanying_minors: people.children,
      ...(pickup !== null && { pickup_point: pickup }),
    });
  };
  return (
    <Screen
      title={t('rides:book.leaves', { name, departure: leaves(departureOf(offer)) })}
      onBack={onBack}
      figure={(size) => (
        <HalfFigure
          tile={offer.driver.tile}
          side="right"
          radius={size / 2}
          style={{ marginRight: -layout.screenMargin }}
        />
      )}
      message={<OfflineMessage updatedAt={null} />}
      content={
        <>
          <DirectionField choice={choice} value={direction} onChange={setChosen} />
          {/* The time in the title is that of the way there. */}
          {direction !== 'to_event' && <WayBack direction={offer.direction} />}
          <PeopleFields
            value={people}
            onChange={setPeople}
            car={{ free: offer.seats_left, driver: name, direction: direction ?? offer.direction }}
          />
        </>
      }
      ending={{
        label: t('rides:pickup.continue'),
        content: (
          <>
            <PlaceField
              kind="pickup"
              you={you}
              value={pickup}
              onChange={setPickup}
              near={event.venue_point ?? null}
            />
            <Notice you={you} other={{ tile: offer.driver.tile, name }}>
              {t('rides:privacy')}
            </Notice>
            <OnlineSignpost
              label={t('rides:book.send')}
              busy={busy}
              error={error && !isMade ? t(problemMessageKey(error, 'ride')) : null}
              {...((isTaken || isTooMany) && { disabled: true, reason })}
              onPress={send}
            />
          </>
        ),
      }}
    >
      <AppText color="onHeader">{event.title}</AppText>
      <AppText color="onHeader">{when}</AppText>
    </Screen>
  );
}
