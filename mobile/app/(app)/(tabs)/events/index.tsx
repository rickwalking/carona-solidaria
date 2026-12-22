import { EventsScreen } from '@/features/events';
import { useNextRide } from '@/features/rides';

export default function EventsRoute() {
  return <EventsScreen nextRide={useNextRide()} />;
}
