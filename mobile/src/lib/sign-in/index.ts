import { onlineManager } from '@tanstack/react-query';

import { ApiProblem, NetworkError } from '@/api/problem';
import { openSession } from '@/lib/session/account';

import { askApple } from './apple';
import { SignInUnavailableError } from './errors';
import { askGoogle } from './google';
import { createNonce } from './nonce';
import type { ProviderAnswer } from './types';

export { isAppleAvailable } from './apple';

export type SignInProvider = 'google' | 'apple';

const ASK = { google: askGoogle, apple: askApple } as const;

/**
 * Signs in with the provider and opens the session, or does nothing when the person closed the
 * provider's window. `onName` gets the name first: the session opens onboarding, which shows it,
 * and Apple says it only once. Whatever a provider SDK throws stays here: its text can name the
 * account.
 */
export async function signInWith(
  provider: SignInProvider,
  onName: (name: string | null) => void,
): Promise<void> {
  const answer = await askProvider(provider);
  if (answer === null) return;
  onName(answer.name);
  await openSession(answer.credentials);
}

async function askProvider(provider: SignInProvider): Promise<ProviderAnswer | null> {
  try {
    return await ASK[provider](createNonce);
  } catch {
    if (!onlineManager.isOnline()) throw new NetworkError('unreachable');
    throw new SignInUnavailableError();
  }
}

/** The provider is the problem, on the phone or as our API sees it. */
export const isProviderDown = (error: unknown): boolean =>
  error instanceof SignInUnavailableError ||
  (error instanceof ApiProblem && error.type === 'provider-unavailable');
