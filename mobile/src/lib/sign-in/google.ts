import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { Platform } from 'react-native';

import { getEnv } from '@/lib/config/env';

import { SignInUnavailableError } from './errors';
import type { CreateNonce } from './nonce';
import type { ProviderAnswer } from './types';

/** Every time: the SDK keeps a failed configuration until the next one. */
function configure(): void {
  const { googleWebClientId, googleIosClientId } = getEnv();
  const needsIosClient = Platform.OS === 'ios' && googleIosClientId === undefined;
  if (googleWebClientId === undefined || needsIosClient) throw new SignInUnavailableError();
  GoogleSignin.configure({
    webClientId: googleWebClientId,
    ...(googleIosClientId !== undefined && { iosClientId: googleIosClientId }),
  });
}

/**
 * The SDK remembers the account, and gives a token of that account that can be an hour old.
 * The API refuses old ones, and the next person on this phone must be able to choose.
 */
const forget = () => GoogleSignin.signOut().catch(() => undefined);

export async function askGoogle(createNonce: CreateNonce): Promise<ProviderAnswer | null> {
  configure();
  // iOS tokens must carry a nonce (ADR 0004); on Android the SDK takes none.
  const nonce = Platform.OS === 'ios' ? await createNonce() : null;
  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  await forget();
  // `patches/` adds this option to the free module; Google's own SDK has it (ADR 0004).
  const answer = await GoogleSignin.signIn(nonce === null ? {} : { nonce: nonce.sha256 });
  if (answer.type === 'cancelled') return null;
  await forget();
  const { idToken, user } = answer.data;
  if (idToken === null) throw new SignInUnavailableError();
  return {
    credentials: {
      provider: 'google',
      id_token: idToken,
      ...(nonce !== null && { nonce: nonce.raw }),
    },
    name: user.name,
  };
}
