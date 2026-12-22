import appConfig from '../../app.config';
import easConfig from '../../eas.json';
import firebaseConfig from '../../firebase.json';
import packageJson from '../../package.json';
import { parseEnv } from '@/lib/config/env';
import fontFiles from '@/ui/theme/font-files.json';
import tokens from '@/ui/tokens.json';

const original = process.env;
const API_BASE_URL = 'https://api.example.org';

function configWith(env: Record<string, string>) {
  process.env = { NODE_ENV: 'test', ...env };
  return appConfig();
}

afterEach(() => {
  process.env = original;
});

describe('app.config.ts', () => {
  it.each([
    ['development', 'app.caronasolidaria.dev', 'caronasolidaria-dev'],
    ['preview', 'app.caronasolidaria.preview', 'caronasolidaria-preview'],
    ['production', 'app.caronasolidaria', 'caronasolidaria'],
  ])('gives %s its own identity', (variant, id, scheme) => {
    const config = configWith({ APP_VARIANT: variant, API_BASE_URL });
    expect(config.ios?.bundleIdentifier).toBe(id);
    expect(config.android?.package).toBe(id);
    expect(config.scheme).toBe(scheme);
    expect(config.runtimeVersion).toEqual({ policy: 'fingerprint' });
    expect(parseEnv(config.extra)).toMatchObject({ variant, apiBaseUrl: API_BASE_URL });
  });

  it('works for local development with no environment at all', () => {
    const config = configWith({});
    expect(parseEnv(config.extra)).toEqual({
      variant: 'development',
      apiBaseUrl: 'http://localhost:8420',
      mapsEnabled: false,
    });
    expect(config.updates).toMatchObject({ enabled: false });
  });

  it.each([
    [{ APP_VARIANT: 'staging' }, 'APP_VARIANT'],
    [{ APP_VARIANT: 'production' }, 'API_BASE_URL'],
    [{ APP_VARIANT: 'preview', API_BASE_URL: 'http://api.example.org' }, 'https'],
    [{ APP_VARIANT: 'preview', API_BASE_URL, ADMIN_BASE_URL: 'http://x.org/admin' }, 'ADMIN'],
    [{ APP_VARIANT: 'production', API_BASE_URL, ADMIN_BASE_URL: 'javascript:x' }, 'ADMIN'],
    [{ SENTRY_DSN: 'https://k@o1.ingest.us.sentry.io/1' }, 'EU'],
    [{ EAS_BUILD: 'true', EAS_BUILD_PLATFORM: 'ios' }, 'GOOGLE_SERVICE_INFO_PLIST'],
    [{ EAS_BUILD: 'true', EAS_BUILD_PLATFORM: 'android' }, 'GOOGLE_SERVICES_JSON'],
    [
      {
        EAS_BUILD: 'true',
        EAS_BUILD_PLATFORM: 'android',
        GOOGLE_SERVICES_JSON: '/tmp/g.json',
        GOOGLE_MAPS_ANDROID_KEY: 'maps',
      },
      'GOOGLE_WEB_CLIENT_ID',
    ],
  ])('refuses %j', (env, message) => {
    expect(() => configWith(env as Record<string, string>)).toThrow(message);
  });

  it('passes the environment on, and the public Google client ids', () => {
    const env = {
      API_BASE_URL,
      GOOGLE_WEB_CLIENT_ID: 'web-client',
      GOOGLE_IOS_CLIENT_ID: 'ios-client',
      SENTRY_DSN: 'https://k@o1.ingest.de.sentry.io/1',
      EAS_PROJECT_ID: 'project',
      ADMIN_BASE_URL: 'http://localhost:8420/admin',
      CHURCH_APP_NAME: 'Caronas',
      GOOGLE_SERVICES_JSON: '/tmp/g.json',
    };
    const development = configWith(env);
    expect(development).toMatchObject({
      name: 'Caronas (Dev)',
      updates: { url: 'https://u.expo.dev/project' },
      android: { googleServicesFile: '/tmp/g.json' },
      extra: {
        googleWebClientId: 'web-client',
        googleIosClientId: 'ios-client',
        sentryDsn: env.SENTRY_DSN,
        eas: { projectId: 'project' },
        adminBaseUrl: env.ADMIN_BASE_URL,
      },
    });
    expect(parseEnv(development.extra)).toMatchObject({
      eas: { projectId: 'project' },
      adminBaseUrl: env.ADMIN_BASE_URL,
    });
    const release = {
      APP_VARIANT: 'production',
      API_BASE_URL,
      ADMIN_BASE_URL: 'https://x.org/admin',
    };
    expect(configWith(release).extra).toMatchObject({ adminBaseUrl: release.ADMIN_BASE_URL });
  });

  it('shows maps in every build for members, and in development only when asked', () => {
    const maps = (env: Record<string, string>) => parseEnv(configWith(env).extra).mapsEnabled;
    expect(maps({ MAPS_ENABLED: 'true' })).toBe(true);
    expect(maps({ MAPS_ENABLED: 'no' })).toBe(false);
    for (const APP_VARIANT of ['preview', 'production']) {
      expect(maps({ APP_VARIANT, API_BASE_URL })).toBe(true);
    }
  });

  it('embeds exactly the four fonts, and starts on the colours of the page', () => {
    const { plugins, android } = configWith({});
    const options = (name: string) =>
      plugins?.find(
        (plugin): plugin is [string, object] => Array.isArray(plugin) && plugin[0] === name,
      )?.[1];
    const files = Object.values(fontFiles).map(({ file }) => `./assets/fonts/${file}.ttf`);
    expect(options('expo-font')).toEqual({ fonts: files });
    expect(options('expo-splash-screen')).toMatchObject({
      backgroundColor: tokens.color.light.page.value,
      dark: { backgroundColor: tokens.color.dark.page.value },
    });
    expect(android?.adaptiveIcon?.backgroundColor).toBe(tokens.color.light.page.value);
  });

  it('never puts a build secret in the app', () => {
    const secrets = {
      GOOGLE_MAPS_IOS_KEY: 'maps-ios',
      GOOGLE_MAPS_ANDROID_KEY: 'maps-android',
      SENTRY_AUTH_TOKEN: 'sentry-auth',
    };
    const { extra } = configWith(secrets);
    for (const secret of Object.values(secrets)) {
      expect(JSON.stringify(extra)).not.toContain(secret);
    }
  });
});

it('gives each EAS profile its variant, environment and channel', () => {
  for (const name of ['development', 'preview', 'production'] as const) {
    expect(easConfig.build[name]).toMatchObject({
      environment: name,
      channel: name,
      env: { APP_VARIANT: name },
    });
  }
  expect(easConfig.build.development.developmentClient).toBe(true);
});

it('keeps every Firebase collection default off', () => {
  expect(firebaseConfig['react-native']).toEqual({
    analytics_auto_collection_enabled: false,
    google_analytics_automatic_screen_reporting_enabled: false,
    google_analytics_adid_collection_enabled: false,
    google_analytics_ssaid_collection_enabled: false,
    analytics_idfv_collection_enabled: false,
    google_analytics_registration_with_ad_network_enabled: false,
    analytics_default_allow_analytics_storage: false,
    analytics_default_allow_ad_storage: false,
    analytics_default_allow_ad_user_data: false,
    analytics_default_allow_ad_personalization_signals: false,
  });
});

it('ships every native module of the plan in the first dev client', () => {
  expect(Object.keys(packageJson.dependencies)).toEqual(
    expect.arrayContaining([
      '@react-native-async-storage/async-storage',
      '@react-native-community/netinfo',
      '@react-native-firebase/analytics',
      '@react-native-firebase/app',
      '@react-native-google-signin/google-signin',
      '@sentry/react-native',
      'expo-apple-authentication',
      'expo-application',
      'expo-build-properties',
      'expo-dev-client',
      'expo-file-system',
      'expo-haptics',
      'expo-linking',
      'expo-localization',
      'expo-location',
      'expo-notifications',
      'expo-secure-store',
      'expo-sharing',
      'expo-updates',
      'expo-web-browser',
      'react-native-maps',
      'react-native-svg',
    ]),
  );
});
