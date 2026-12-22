import * as WebBrowser from 'expo-web-browser';

import { publicPageUrl, type PublicPage } from '@/lib/config/public-pages';

/** In a browser window over the app, so nothing typed so far is lost. */
const open = (page: PublicPage): void =>
  void WebBrowser.openBrowserAsync(publicPageUrl(page)).catch(() => undefined);

export const openTerms = () => open('terms');
export const openPrivacy = () => open('privacy');
