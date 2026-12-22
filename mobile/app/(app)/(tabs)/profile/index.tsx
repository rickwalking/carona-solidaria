import { ProfileScreen, type ProfileLinks } from '@/features/profile';

/** The one place to add a row of S-60: the screen's own story gives its address here. */
const LINKS: ProfileLinks = { homeArea: '/home-area' };

export default function ProfileRoute() {
  return <ProfileScreen {...LINKS} />;
}
