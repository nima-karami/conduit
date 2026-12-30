import * as z from '@conduit/protocol/zod-mini';
import { base64url, CompactEncrypt, compactDecrypt, FlattenedSign, flattenedVerify } from 'jose';
import { importWireKey } from '../public-key';
import { parseStrictJson } from '../strict-json';
import type { PublicJwk } from './identity';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const coordinate = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/));

/**
 * Signed inside encrypted, for one kind of content. The names of the kind are in both layers, so one kind
 * can't be passed off as another. `chars` is the most the content may be.
 */
export function signedEncrypted(kind: string, chars?: number) {
  // Signed as it is (RFC 7797), not as base64: it is inside the encryption, where nothing needs the
  // encoding, and a second round of it costs a third more bytes.
  const signatureHeader = { alg: 'ES256', typ: `${kind}+jws`, b64: false, crit: ['b64'] };
  const protectedText = base64url.encode(JSON.stringify(signatureHeader));
  const cipherHeader = z.strictObject({
    alg: z.literal('ECDH-ES'),
    enc: z.literal('A256GCM'),
    typ: z.literal(`${kind}+jwe`),
    epk: z.strictObject({
      kty: z.literal('EC'),
      crv: z.literal('P-256'),
      x: coordinate,
      y: coordinate,
    }),
  });
  return {
    async seal(text: string, sign: CryptoKey, encrypt: CryptoKey): Promise<string> {
      const { signature } = await new FlattenedSign(encoder.encode(text))
        .setProtectedHeader(signatureHeader)
        .sign(sign);
      return new CompactEncrypt(encoder.encode(`${signature}.${text}`))
        .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM', typ: `${kind}+jwe` })
        .encrypt(encrypt);
    },
    /** Throws unless it was encrypted to this key. `content` isn't trusted until `verify` settles. */
    async open(
      ciphertext: string,
      decrypt: CryptoKey,
    ): Promise<{ content: unknown; verify(sign: PublicJwk): Promise<void> }> {
      cipherHeader.parse(
        parseStrictJson(decoder.decode(base64url.decode(ciphertext.split('.')[0]))),
      );
      const { plaintext } = await compactDecrypt(ciphertext, decrypt, {
        keyManagementAlgorithms: ['ECDH-ES'],
        contentEncryptionAlgorithms: ['A256GCM'],
      });
      const [signature] =
        /^[A-Za-z0-9_-]{86}(?=\.)/.exec(decoder.decode(plaintext.subarray(0, 87))) ?? [];
      if (!signature) throw new Error('No signature');
      const signed = plaintext.subarray(87);
      return {
        content: parseStrictJson(decoder.decode(signed), chars),
        async verify(sign) {
          // The header is this side's own copy, so a sender can't choose another algorithm or type.
          await flattenedVerify(
            { protected: protectedText, signature, payload: signed },
            await importWireKey(sign, true),
            { algorithms: ['ES256'] },
          );
        },
      };
    },
  };
}
