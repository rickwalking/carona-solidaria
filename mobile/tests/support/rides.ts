import type { BookingRead, EventRead, EventRides, OfferRead } from '@/api/generated/model';

/** A Tuesday. */
export const NOW = new Date('2027-01-05T12:00:00-03:00');

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const event = (n: number, day: string, changes: Partial<EventRead> = {}): EventRead => ({
  id: id(n),
  title: 'Culto de Domingo',
  description: null,
  starts_at: `${day}T09:00:00-03:00`,
  ends_at: `${day}T11:30:00-03:00`,
  is_active: true,
  venue_name: 'Igreja Exemplo',
  venue_point: { lat: -10.5, lng: -20.25 },
  ...changes,
});

const area = { lat: -10.5, lng: -20.25 };

export const booking = (changes: Partial<BookingRead> = {}): BookingRead => ({
  id: id(50),
  offer_id: id(51),
  event_id: id(1),
  request_id: null,
  role: 'passenger',
  counterpart: { first_name: 'Marcos', tile: 66 },
  direction: 'to_event',
  departure_at: '2027-01-10T08:15:00-03:00',
  seats: 1,
  accompanying_minors: 0,
  status: 'accepted',
  initiated_by: 'passenger',
  pickup_area_point: null,
  created_at: '2027-01-01T08:15:00-03:00',
  decided_at: null,
  cancelled_at: null,
  ...changes,
});

export const offer = (changes: Partial<OfferRead> = {}): OfferRead => ({
  id: id(51),
  event_id: id(1),
  bookings: [],
  created_at: '2027-01-01T08:15:00-03:00',
  departure_at: '2027-01-10T08:15:00-03:00',
  direction: 'round_trip',
  notes: null,
  notes_hidden: false,
  origin_area_point: area,
  seats_taken: 0,
  seats_total: 3,
  status: 'open',
  vehicle_description: 'Gol prata',
  ...changes,
});

export const request = (
  changes: Partial<EventRides['requests'][number]> = {},
): EventRides['requests'][number] => ({
  id: id(52),
  event_id: id(1),
  accompanying_minors: 0,
  created_at: '2027-01-01T08:15:00-03:00',
  direction: 'round_trip',
  notes: null,
  notes_hidden: false,
  pickup_area_point: area,
  seats_needed: 1,
  status: 'open',
  ...changes,
});

export function ridesFor(of: EventRead, mine: Partial<EventRides>): EventRides {
  const { description: _description, venue_point: _point, ...rideEvent } = of;
  return { event: rideEvent, offers: [], requests: [], bookings: [], ...mine };
}
