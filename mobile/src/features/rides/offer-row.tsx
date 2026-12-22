import { useTranslation } from 'react-i18next';

import type { BookingRead, Counterpart, NearbyOfferPublic } from '@/api/generated/model';
import { RideRow } from '@/ui';

import { departureOf } from './ride';

/** The first name, or "Motorista" once the account was deleted. */
export function useDriverName() {
  const { t } = useTranslation('rides');
  return ({ first_name }: Counterpart): string => first_name ?? t('driver');
}

/** The same for a passenger. */
export function usePassengerName() {
  const { t } = useTranslation('rides');
  return ({ first_name }: Counterpart): string => first_name ?? t('passenger');
}

/** The other person of a booking of mine, by whichever side they are on. */
export function useCounterpartName() {
  const [driver, passenger] = [useDriverName(), usePassengerName()];
  return ({ role, counterpart }: BookingRead): string =>
    (role === 'driver' ? passenger : driver)(counterpart);
}

interface OfferRowProps {
  offer: NearbyOfferPublic;
  line?: boolean;
  onPress: () => void;
}

export function OfferRow({ offer, line = true, onPress }: OfferRowProps) {
  const nameOf = useDriverName();
  return (
    <RideRow
      name={nameOf(offer.driver)}
      direction={offer.direction}
      departure={departureOf(offer)}
      freeSeats={offer.seats_left}
      distanceKm={offer.distance_m / 1000}
      line={line}
      onPress={onPress}
    />
  );
}
