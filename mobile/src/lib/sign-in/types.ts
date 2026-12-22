import type { SsoCredentials } from '@/lib/session/account';

export interface ProviderAnswer {
  credentials: SsoCredentials;
  /** To fill in the first form. The API does not take it from the provider. */
  name: string | null;
}
