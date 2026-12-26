import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { z } from 'zod';

const challengeOf = z.object({ challenge: z.string() });
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest();

export async function enrollTestPasskey(origin: string, cookie: string) {
  const key = testPasskey(origin);
  const reply = z.object({ ok: z.literal(true), value: z.unknown() });
  async function register(suffix: string, body: unknown) {
    const response = await fetch(`${origin}/v2/passkeys${suffix}`, {
      method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return reply.parse(await response.json()).value;
  }
  const options = await register('/options', {});
  await register('', { name: 'Test authenticator', attestation: key.registration(options) });
  return key;
}

/** A test authenticator sending WebAuthn registration and assertion responses to the real verifier. */
function testPasskey(origin: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = z.object({ x: z.string(), y: z.string() }).parse(publicKey.export({ format: 'jwk' }));
  const credential = randomBytes(32);
  const id = credential.toString('base64url');
  const rpHash = sha256(new URL(origin).hostname);
  let count = 0;
  const envelope = { id, rawId: id, type: 'public-key', clientExtensionResults: {} } as const;
  const clientData = (type: 'webauthn.create' | 'webauthn.get', options: unknown) =>
    Buffer.from(
      JSON.stringify({
        type,
        origin,
        challenge: challengeOf.parse(options).challenge,
        crossOrigin: false,
      }),
    );
  function authenticatorData(flags: number) {
    const header = Buffer.alloc(37);
    rpHash.copy(header);
    header.writeUInt8(flags, 32);
    header.writeUInt32BE(count, 33);
    return header;
  }

  return {
    registration(options: unknown): RegistrationResponseJSON {
      const key = isoCBOR.encode(
        new Map<number, number | Uint8Array>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(jwk.x, 'base64url')],
          [-3, Buffer.from(jwk.y, 'base64url')],
        ]),
      );
      const credentialLength = Buffer.alloc(2);
      credentialLength.writeUInt16BE(credential.length);
      const authData = Buffer.concat([
        authenticatorData(0x45),
        Buffer.alloc(16),
        credentialLength,
        credential,
        key,
      ]);
      const attestation = isoCBOR.encode(
        new Map<string, string | Uint8Array | Map<string, never>>([
          ['fmt', 'none'],
          ['authData', authData],
          ['attStmt', new Map<string, never>()],
        ]),
      );
      return {
        ...envelope,
        response: {
          clientDataJSON: clientData('webauthn.create', options).toString('base64url'),
          attestationObject: Buffer.from(attestation).toString('base64url'),
        },
      };
    },
    assertion(options: unknown) {
      count += 1;
      const data = clientData('webauthn.get', options);
      const auth = authenticatorData(5);
      return {
        ...envelope,
        response: {
          clientDataJSON: data.toString('base64url'),
          authenticatorData: auth.toString('base64url'),
          signature: sign('sha256', Buffer.concat([auth, sha256(data)]), privateKey).toString(
            'base64url',
          ),
        },
      } satisfies AuthenticationResponseJSON;
    },
  };
}
