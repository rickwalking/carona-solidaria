import type { BookingRead } from '@/api/generated/model';
import type { PairSituation } from '@/ui';

export type Ending =
  | 'declinedByDriver'
  | 'declinedByYou'
  | 'declinedByPassenger'
  | 'cancelledByYou'
  | 'cancelledByDriver'
  | 'cancelledByPassenger'
  | 'expired'
  | 'expiredInvitation';

/** Why a booking ended before the ride, from the side of whoever reads it. */
export function endingOf({
  status,
  role,
  initiated_by,
}: Pick<BookingRead, 'status' | 'role' | 'initiated_by'>): Ending | null {
  switch (status) {
    case 'declined':
      // Whoever did not ask is the one who answered.
      if (initiated_by !== role) return 'declinedByYou';
      return role === 'passenger' ? 'declinedByDriver' : 'declinedByPassenger';
    case 'cancelled_by_driver':
      return role === 'driver' ? 'cancelledByYou' : 'cancelledByDriver';
    case 'cancelled_by_passenger':
      return role === 'passenger' ? 'cancelledByYou' : 'cancelledByPassenger';
    case 'expired':
      return initiated_by === 'driver' ? 'expiredInvitation' : 'expired';
    default:
      return null;
  }
}

/** The drawing of the two halves. `over`: the time of a confirmed ride has passed. */
export function situationOf(
  booking: Pick<BookingRead, 'status' | 'role' | 'initiated_by'>,
  over: boolean,
): PairSituation {
  if (booking.status === 'pending') {
    return booking.initiated_by === booking.role ? 'asked' : 'invited';
  }
  if (booking.status === 'completed') return 'finished';
  if (booking.status === 'accepted') return over ? 'finished' : 'confirmed';
  return 'cancelled';
}
