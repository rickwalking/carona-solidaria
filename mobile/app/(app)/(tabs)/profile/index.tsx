import type { Href } from 'expo-router';

import { ProfileScreen, type ProfileLinks } from '@/features/profile';
import { usePushDenied } from '@/lib/notifications';

/** The one place to add a row of S-60: the screen's own story gives its address here. */
const LINKS: Omit<ProfileLinks, 'notifications'> = {
  homeArea: '/home-area',
  blocked: '/settings/blocked',
};
const NOTIFICATIONS: Href = '/settings/notifications';

export default function ProfileRoute() {
  const denied = usePushDenied();
  return <ProfileScreen {...LINKS} notifications={{ href: NOTIFICATIONS, denied }} />;
}
