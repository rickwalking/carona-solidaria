import { createInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';

import account from './pt-BR/account.json';
import auth from './pt-BR/auth.json';
import boot from './pt-BR/boot.json';
import common from './pt-BR/common.json';
import errors from './pt-BR/errors.json';
import events from './pt-BR/events.json';
import gallery from './pt-BR/gallery.json';
import homeArea from './pt-BR/homeArea.json';
import inbox from './pt-BR/inbox.json';
import notifications from './pt-BR/notifications.json';
import profile from './pt-BR/profile.json';
import rides from './pt-BR/rides.json';
import safety from './pt-BR/safety.json';
import ui from './pt-BR/ui.json';

/** One file per feature. The church name and verses are interpolated, never written here. */
export const resources = {
  account,
  auth,
  boot,
  common,
  errors,
  events,
  gallery,
  homeArea,
  inbox,
  notifications,
  profile,
  rides,
  safety,
  ui,
} as const;

export const i18n = createInstance();

void i18n.use(initReactI18next).init({
  lng: 'pt-BR',
  fallbackLng: 'pt-BR',
  resources: { 'pt-BR': resources },
  ns: Object.keys(resources),
  defaultNS: 'common',
  initAsync: false,
  // React Native renders text, not HTML.
  interpolation: { escapeValue: false },
});
