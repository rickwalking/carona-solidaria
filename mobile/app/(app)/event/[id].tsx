import { EventScreen } from '@/features/events';
import { EventRides } from '@/features/rides';

export default function EventRoute() {
  return <EventScreen rides={(slot) => <EventRides {...slot} />} />;
}
