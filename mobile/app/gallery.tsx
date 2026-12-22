import { Redirect } from 'expo-router';

import { GalleryScreen } from '@/features/gallery';
import { isDevelopmentBuild } from '@/lib/config/development';

/** Every component and state, for developers. Other builds treat the link as any wrong one. */
export default function GalleryRoute() {
  return isDevelopmentBuild() ? <GalleryScreen /> : <Redirect href="/" />;
}
