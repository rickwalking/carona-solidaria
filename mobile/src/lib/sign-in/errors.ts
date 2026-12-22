/** The provider cannot sign anyone in now: not configured, not installed, or it failed. */
export class SignInUnavailableError extends Error {
  override readonly name = 'SignInUnavailableError';

  constructor() {
    // Nothing of the provider's own message: it can name the account.
    super('Sign-in provider unavailable');
  }
}
