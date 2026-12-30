// By its own path: see network/verify.ts.

import * as z from '@conduit/protocol/zod-mini';
import * as base64url from 'jose/base64url';

const publicPoint = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/));
const publicKey = z.strictObject({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: publicPoint,
  y: publicPoint,
  ext: z.optional(z.boolean()),
  key_ops: z.optional(z.array(z.string()).check(z.maxLength(1))),
  alg: z.optional(z.string().check(z.maxLength(16))),
  use: z.optional(z.enum(['sig', 'enc'])),
});

export async function importWireKey(input: JsonWebKey, signing: boolean): Promise<CryptoKey> {
  const { kty, crv, x, y, key_ops, alg, use } = publicKey.parse(input);
  for (const coordinate of [x, y]) {
    if (base64url.encode(base64url.decode(coordinate)) !== coordinate)
      throw new Error('Invalid coordinate');
  }
  if (
    (use && use !== (signing ? 'sig' : 'enc')) ||
    (alg && alg !== (signing ? 'ES256' : 'ECDH-ES')) ||
    key_ops?.some((usage) => usage !== (signing ? 'verify' : 'deriveBits'))
  ) {
    throw new Error('Invalid public key purpose');
  }
  return crypto.subtle.importKey(
    'jwk',
    { kty, crv, x, y },
    { name: signing ? 'ECDSA' : 'ECDH', namedCurve: 'P-256' },
    false,
    signing ? ['verify'] : [],
  );
}

export function samePublicKey(a: JsonWebKey, b: JsonWebKey): boolean {
  return a.x === b.x && a.y === b.y;
}
