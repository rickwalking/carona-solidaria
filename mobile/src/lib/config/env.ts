import Constants from 'expo-constants';
import { z } from 'zod';

/** Values `app.config.ts` puts in `extra`. Nothing here is a secret: it ships in the app. */
const extraSchema = z.object({
  variant: z.enum(['development', 'preview', 'production']),
  apiBaseUrl: z.url().transform((url) => url.replace(/\/+$/, '')),
  /** The coordinators' console. */
  adminBaseUrl: z.url({ protocol: /^https?$/ }).optional(),
  sentryDsn: z.string().min(1).optional(),
  /** OAuth client ids of Google sign-in, public values. Without them it is not available. */
  googleWebClientId: z.string().min(1).optional(),
  googleIosClientId: z.string().min(1).optional(),
  /** Without the Google Maps key of the build, a map would crash on Android. */
  mapsEnabled: z.boolean().default(false),
  /** Push tokens belong to this Expo project. Without it there are no pushes. */
  eas: z.object({ projectId: z.string().min(1) }).optional(),
});

export type AppEnv = z.infer<typeof extraSchema>;

export function parseEnv(extra: unknown): AppEnv {
  return extraSchema.parse(extra);
}

let cached: AppEnv | undefined;

export function getEnv(): AppEnv {
  cached ??= parseEnv(Constants.expoConfig?.extra);
  return cached;
}
