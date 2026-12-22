import * as AppleAuthentication from 'expo-apple-authentication';
import { Platform } from 'react-native';

import { SignInUnavailableError } from './errors';
import type { CreateNonce } from './nonce';
import type { ProviderAnswer } from './types';

const CANCELLED = 'ERR_REQUEST_CANCELED';

/** iPhones only, as Apple requires it next to other sign-in buttons there. */
export async function isAppleAvailable(): Promise<boolean> {
  if (Platform.OS !== 'ios') return false;
  return AppleAuthentication.isAvailableAsync().catch(() => false);
}

export async function askApple(createNonce: CreateNonce): Promise<ProviderAnswer | null> {
  const nonce = await createNonce();
  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: nonce.sha256,
    });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === CANCELLED) return null;
    throw error;
  }
  const { identityToken, authorizationCode, fullName } = credential;
  if (identityToken === null || authorizationCode === null) throw new SignInUnavailableError();
  return {
    credentials: {
      provider: 'apple',
      id_token: identityToken,
      authorization_code: authorizationCode,
      nonce: nonce.raw,
    },
    // Apple tells the name once, at the very first sign-in.
    name: [fullName?.givenName, fullName?.familyName].filter(Boolean).join(' ') || null,
  };
}
