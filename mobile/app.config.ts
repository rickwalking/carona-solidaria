import fs from 'node:fs';
import path from 'node:path';

import type { ExpoConfig } from 'expo/config';

/**
 * Everything that differs per environment or per church comes from environment variables:
 * a local `.env` for development, EAS environment variables for builds (the root
 * `.env.example` lists them). Nothing in `extra` may be a secret, it ships inside the app.
 */
const VARIANTS = {
  development: { idSuffix: '.dev', nameSuffix: ' (Dev)', schemeSuffix: '-dev' },
  preview: { idSuffix: '.preview', nameSuffix: ' (Preview)', schemeSuffix: '-preview' },
  production: { idSuffix: '', nameSuffix: '', schemeSuffix: '' },
} as const;

type Variant = keyof typeof VARIANTS;

/** `page` of `src/ui/tokens.json`, light and dark. */
const LIGHT_PAGE = '#FDFDFD';
const DARK_PAGE = '#161616';

/** DESIGN.md section 3: exactly these four, one family each. `src/ui/theme/font-files.json` names them. */
const FONTS = [
  './assets/fonts/Piazzolla-ExtraBold.ttf',
  './assets/fonts/Piazzolla-Black.ttf',
  './assets/fonts/AlegreyaSans-Medium.ttf',
  './assets/fonts/AlegreyaSans-ExtraBold.ttf',
];

const LOCAL_API = 'http://localhost:8420';
const LOCATION_PURPOSE =
  'Usamos sua localização só quando você pede, para marcar de onde você costuma sair e mostrar caronas perto.';

function env(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

function required(name: string, reason: string): string {
  const value = env(name);
  if (value === undefined) throw new Error(`app.config.ts: set ${name} (${reason})`);
  return value;
}

/** The EAS file variable, or a git-ignored local copy. `expo prebuild` fails without one. */
function firebaseFile(name: string, localCopy: string): { googleServicesFile?: string } {
  const file =
    env(name) ?? (fs.existsSync(path.join(__dirname, localCopy)) ? localCopy : undefined);
  return file === undefined ? {} : { googleServicesFile: file };
}

function readVariant(): Variant {
  const value = env('APP_VARIANT') ?? 'development';
  if (!(value in VARIANTS)) throw new Error(`app.config.ts: unknown APP_VARIANT "${value}"`);
  return value as Variant;
}

function readApiBaseUrl(variant: Variant): string {
  if (variant === 'development') return env('API_BASE_URL') ?? LOCAL_API;
  const url = required('API_BASE_URL', `the ${variant} build has no default API`);
  if (!url.startsWith('https://')) {
    throw new Error(`app.config.ts: API_BASE_URL must use https in ${variant}`);
  }
  return url;
}

/** The coordinators' console. Optional: without it the app shows their notices only. */
function readAdminBaseUrl(variant: Variant): string | undefined {
  const url = env('ADMIN_BASE_URL');
  if (url !== undefined && variant !== 'development' && !url.startsWith('https://')) {
    throw new Error(`app.config.ts: ADMIN_BASE_URL must use https in ${variant}`);
  }
  return url;
}

function readSentryDsn(): string | undefined {
  const dsn = env('SENTRY_DSN');
  if (dsn === undefined) return undefined;
  // Error reports stay in the EU (CS-000 plan section 2).
  if (!/^https:\/\/\w+@\w+\.ingest\.de\.sentry\.io\/\d+$/.test(dsn)) {
    throw new Error('app.config.ts: SENTRY_DSN must be a Sentry EU (ingest.de.sentry.io) DSN');
  }
  return dsn;
}

/**
 * A flag of its own, because an over-the-air update is prepared where the secret keys cannot be
 * read. Builds for members always have the keys (`assertNativeConfigOnEas`).
 */
const readMapsEnabled = (variant: Variant): boolean =>
  variant !== 'development' || env('MAPS_ENABLED') === 'true';

/**
 * On an EAS builder every native module must be configured, or the dev client would ship
 * without it. Elsewhere (`expo config`, lint, tests) the values may be missing: secret
 * variables cannot be read outside the builder.
 */
function assertNativeConfigOnEas(): void {
  if (env('EAS_BUILD') !== 'true') return;
  const names =
    env('EAS_BUILD_PLATFORM') === 'ios'
      ? [
          'GOOGLE_SERVICE_INFO_PLIST',
          'GOOGLE_MAPS_IOS_KEY',
          'GOOGLE_SIGN_IN_IOS_URL_SCHEME',
          'GOOGLE_WEB_CLIENT_ID',
          'GOOGLE_IOS_CLIENT_ID',
        ]
      : ['GOOGLE_SERVICES_JSON', 'GOOGLE_MAPS_ANDROID_KEY', 'GOOGLE_WEB_CLIENT_ID'];
  for (const name of names) required(name, 'EAS environment variable needed by the native build');
}

export default function appConfig(): ExpoConfig {
  const variant = readVariant();
  const { idSuffix, nameSuffix, schemeSuffix } = VARIANTS[variant];
  assertNativeConfigOnEas();

  const appId = `${env('APP_IDENTIFIER') ?? 'app.caronasolidaria'}${idSuffix}`;
  const projectId = env('EAS_PROJECT_ID');
  const owner = env('EXPO_OWNER');
  const icon = env('CHURCH_ICON') ?? `./assets/images/icon-${variant}.png`;
  const splash = env('CHURCH_SPLASH') ?? './assets/images/splash.png';
  const iosMapsKey = env('GOOGLE_MAPS_IOS_KEY');
  const androidMapsKey = env('GOOGLE_MAPS_ANDROID_KEY');
  const iosUrlScheme = env('GOOGLE_SIGN_IN_IOS_URL_SCHEME');
  const sentryOrg = env('SENTRY_ORG');
  const sentryProject = env('SENTRY_PROJECT');

  const sentryDsn = readSentryDsn();
  const adminBaseUrl = readAdminBaseUrl(variant);
  const googleWebClientId = env('GOOGLE_WEB_CLIENT_ID');
  const googleIosClientId = env('GOOGLE_IOS_CLIENT_ID');

  return {
    name: `${env('CHURCH_APP_NAME') ?? 'Carona Solidária'}${nameSuffix}`,
    slug: 'carona-solidaria',
    ...(owner !== undefined && { owner }),
    version: '0.1.0',
    scheme: `${env('APP_SCHEME') ?? 'caronasolidaria'}${schemeSuffix}`,
    platforms: ['ios', 'android'],
    orientation: 'portrait',
    userInterfaceStyle: 'automatic',
    icon,
    runtimeVersion: { policy: 'fingerprint' },
    updates: {
      checkAutomatically: 'ON_LOAD',
      fallbackToCacheTimeout: 0,
      ...(projectId === undefined
        ? { enabled: false }
        : { url: `https://u.expo.dev/${projectId}` }),
    },
    ios: {
      bundleIdentifier: appId,
      supportsTablet: false,
      usesAppleSignIn: true,
      ...firebaseFile('GOOGLE_SERVICE_INFO_PLIST', './GoogleService-Info.plist'),
      config: { usesNonExemptEncryption: false },
    },
    android: {
      package: appId,
      ...firebaseFile('GOOGLE_SERVICES_JSON', './google-services.json'),
      adaptiveIcon: { foregroundImage: icon, backgroundColor: LIGHT_PAGE },
      allowBackup: false,
      blockedPermissions: [
        'android.permission.ACCESS_BACKGROUND_LOCATION',
        'com.google.android.gms.permission.AD_ID',
      ],
    },
    plugins: [
      'expo-router',
      ['expo-font', { fonts: FONTS }],
      [
        'expo-splash-screen',
        {
          image: splash,
          imageWidth: 160,
          backgroundColor: LIGHT_PAGE,
          dark: { image: splash, backgroundColor: DARK_PAGE },
        },
      ],
      'expo-system-ui',
      ['expo-secure-store', { faceIDPermission: false }],
      ['expo-localization', { supportedLocales: ['pt-BR'] }],
      'expo-web-browser',
      'expo-sharing',
      'expo-notifications',
      'expo-apple-authentication',
      [
        'expo-location',
        {
          locationWhenInUsePermission: LOCATION_PURPOSE,
          locationAlwaysPermission: false,
          locationAlwaysAndWhenInUsePermission: false,
          motionUsagePermission: false,
        },
      ],
      [
        'react-native-maps',
        {
          ...(iosMapsKey !== undefined && { iosGoogleMapsApiKey: iosMapsKey }),
          ...(androidMapsKey !== undefined && { androidGoogleMapsApiKey: androidMapsKey }),
        },
      ],
      '@react-native-firebase/app',
      ['@react-native-firebase/analytics', { ios: { withoutAdIdSupport: true } }],
      // Firebase 27 needs dynamic frameworks on iOS, and Google Sign-In has to share its
      // Google libraries through Swift packages instead of linking them twice.
      ['expo-build-properties', { ios: { useFrameworks: 'dynamic' } }],
      [
        '@react-native-google-signin/google-signin',
        { iosDependencyManager: 'spm', ...(iosUrlScheme !== undefined && { iosUrlScheme }) },
      ],
      [
        '@sentry/react-native/expo',
        {
          url: 'https://de.sentry.io/',
          ...(sentryOrg !== undefined && { organization: sentryOrg }),
          ...(sentryProject !== undefined && { project: sentryProject }),
        },
      ],
    ],
    experiments: { typedRoutes: true },
    extra: {
      variant,
      apiBaseUrl: readApiBaseUrl(variant),
      ...(adminBaseUrl !== undefined && { adminBaseUrl }),
      ...(sentryDsn !== undefined && { sentryDsn }),
      ...(googleWebClientId !== undefined && { googleWebClientId }),
      ...(googleIosClientId !== undefined && { googleIosClientId }),
      mapsEnabled: readMapsEnabled(variant),
      ...(projectId !== undefined && { eas: { projectId } }),
    },
  };
}
