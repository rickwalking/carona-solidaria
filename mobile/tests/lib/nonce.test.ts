import { createHash } from 'node:crypto';

import { createNonce } from '@/lib/sign-in/nonce';

// The native module, done by Node.
jest.mock('expo-crypto', () => {
  const node = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    getRandomBytesAsync: async (count: number) => new Uint8Array(node.randomBytes(count)),
    digestStringAsync: async (algorithm: string, text: string) =>
      node.createHash(algorithm).update(text).digest('hex'),
  };
});

it('gives the hash in the form that the API compares, and never the same twice', async () => {
  const [one, two] = [await createNonce(), await createNonce()];
  // `check_nonce` in backend/app/core/oidc.py: hashlib.sha256(nonce.encode()).hexdigest().
  expect(one.sha256).toBe(createHash('sha256').update(one.raw).digest('hex'));
  expect(one.raw).toMatch(/^[0-9a-f]{64}$/);
  expect(one.raw).not.toBe(two.raw);
});
