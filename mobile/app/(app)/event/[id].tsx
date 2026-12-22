import { EventScreen } from '@/features/events';
import { EventRides } from '@/features/rides';

/** CS-018 adds `onOffer` to `EventRides`, and with it "Ofereço carona". */
export default function EventRoute() {
  return <EventScreen rides={(slot) => <EventRides {...slot} />} />;
}
