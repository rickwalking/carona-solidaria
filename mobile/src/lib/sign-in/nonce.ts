import * as Crypto from 'expo-crypto';

/** Ties a token to one sign-in: the provider signs the hash, our API gets the raw value. */
export interface Nonce {
  /** 64 characters. Never logged, sent only to our API. */
  raw: string;
  /** SHA-256 of `raw` in lowercase hex, which is what the API compares (ADR 0004). */
  sha256: string;
}

export type CreateNonce = () => Promise<Nonce>;

export const createNonce: CreateNonce = async () => {
  const bytes = await Crypto.getRandomBytesAsync(32);
  const raw = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { raw, sha256: await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, raw) };
};
