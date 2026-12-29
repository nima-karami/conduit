import { base64url, CompactEncrypt, compactDecrypt, FlattenedSign, flattenedVerify } from 'jose';
import * as z from 'zod';
import { importWireKey } from '../public-key';
import { parseStrictJson } from '../strict-json';
import type { PublicJwk } from './identity';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const coordinate = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** What a layer of this format needs done with keys. Each has its keys already, or takes public ones. */
export interface Signer {
  /** Of `header.text`, a dot and the payload (RFC 7797). */
  sign(header: SignatureHeader, payload: Uint8Array): string | Promise<string>;
}
export interface Encrypter {
  encrypt(header: CipherHeader, plaintext: Uint8Array): string | Promise<string>;
}
export interface Opener {
  decrypt(ciphertext: string): Uint8Array | Promise<Uint8Array>;
  verify(
    header: SignatureHeader,
    payload: Uint8Array,
    signature: string,
    sign: PublicJwk,
  ): void | Promise<void>;
}
export interface SignatureHeader {
  text: string;
  value: { alg: string; typ: string; b64: false; crit: string[] };
}
export type CipherHeader = { alg: 'ECDH-ES'; enc: 'A256GCM'; typ: string };

export const webSigner = (key: CryptoKey): Signer => ({
  async sign(header, payload) {
    const { signature } = await new FlattenedSign(payload)
      .setProtectedHeader(header.value)
      .sign(key);
    return signature;
  },
});
export const webEncrypter = (key: CryptoKey): Encrypter => ({
  encrypt: (header, plaintext) =>
    new CompactEncrypt(plaintext).setProtectedHeader(header).encrypt(key),
});
export const webOpener = (key: CryptoKey): Opener => ({
  async decrypt(ciphertext) {
    const { plaintext } = await compactDecrypt(ciphertext, key, {
      keyManagementAlgorithms: ['ECDH-ES'],
      contentEncryptionAlgorithms: ['A256GCM'],
    });
    return plaintext;
  },
  async verify(header, payload, signature, sign) {
    await flattenedVerify(
      { protected: header.text, signature, payload },
      await importWireKey(sign, true),
      { algorithms: ['ES256'] },
    );
  },
});

/**
 * Signed inside encrypted, for one kind of content. The names of the kind are in both layers, so one kind
 * can't be passed off as another. `chars` is the most the content may be.
 */
export function signedEncrypted(kind: string, chars?: number) {
  // Signed as it is (RFC 7797), not as base64: it is inside the encryption, where nothing needs the
  // encoding, and a second round of it costs a third more bytes.
  const value = { alg: 'ES256', typ: `${kind}+jws`, b64: false as const, crit: ['b64'] };
  const signatureHeader: SignatureHeader = {
    text: base64url.encode(JSON.stringify(value)),
    value,
  };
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
    async seal(text: string, signer: Signer, encrypter: Encrypter): Promise<string> {
      const signature = await signer.sign(signatureHeader, encoder.encode(text));
      return encrypter.encrypt(
        { alg: 'ECDH-ES', enc: 'A256GCM', typ: `${kind}+jwe` },
        encoder.encode(`${signature}.${text}`),
      );
    },
    /** Throws unless it was encrypted to this key. `content` isn't trusted until `verify` settles. */
    async open(
      ciphertext: string,
      opener: Opener,
    ): Promise<{ content: unknown; verify(sign: PublicJwk): Promise<void> }> {
      cipherHeader.parse(
        parseStrictJson(decoder.decode(base64url.decode(ciphertext.split('.')[0]))),
      );
      const plaintext = await opener.decrypt(ciphertext);
      const [signature] =
        /^[A-Za-z0-9_-]{86}(?=\.)/.exec(decoder.decode(plaintext.subarray(0, 87))) ?? [];
      if (!signature) throw new Error('No signature');
      const signed = plaintext.subarray(87);
      return {
        content: parseStrictJson(decoder.decode(signed), chars),
        async verify(sign) {
          // The header is this side's own copy, so a sender can't choose another algorithm or type.
          await opener.verify(signatureHeader, signed, signature, sign);
        },
      };
    },
  };
}
