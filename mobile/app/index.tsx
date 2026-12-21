import { Redirect } from 'expo-router';

import { homeFor } from '@/lib/session/gate';
import { useSessionStore } from '@/lib/session/store';

export default function Index() {
  const home = homeFor(useSessionStore((state) => state.status));
  return home === null ? null : <Redirect href={home} />;
}
