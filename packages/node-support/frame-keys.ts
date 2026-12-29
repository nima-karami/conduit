import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  KeyObject,
  randomBytes,
  sign as signBytes,
  verify as verifyBytes,
} from 'node:crypto';
import type { FrameKeys } from '@conduit/protocol/network/seal';
import type { Encrypter, Opener, Signer } from '@conduit/protocol/network/signed-encrypted';
import { readWireKey } from '@conduit/protocol/public-key';
import { loopShare } from './loop-share';

/*
 * The steps of `webFrameKeys` with Node's own crypto, which answers at once. A KeyObject can be exported, unlike the
 * handles of WebCrypto, so none leaves this file: what it returns are functions, and its errors name no key.
 *
 * Nothing here waits by itself, so many frames at once would hold the event loop. The first step of each asks for its
 * share. The second follows at once, or a frame would queue twice.
 */

const decode = (text: string) => Buffer.from(text, 'base64url');

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const dsaEncoding = 'ieee-p1363';

const uint32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};
/** What RFC 7518 §4.6.2 hashes behind the secret, for A256GCM and no names of the two sides. */
const DERIVE = Buffer.concat([
  uint32('A256GCM'.length),
  Buffer.from('A256GCM'),
  uint32(0),
  uint32(0),
  uint32(256),
]);
/** Runs `use` with the key of one frame's content. Both buffers are cleared after it, also when it fails. */
function withContentKey<T>(privateKey: KeyObject, publicKey: KeyObject, use: (key: Buffer) => T) {
  const secret = diffieHellman({ privateKey, publicKey });
  let key: Buffer | undefined;
  try {
    key = createHash('sha256').update(uint32(1)).update(secret).update(DERIVE).digest();
    return use(key);
  } finally {
    secret.fill(0);
    key?.fill(0);
  }
}
const signed = (header: string, payload: Uint8Array) =>
  Buffer.concat([Buffer.from(`${header}.`), payload]);

function signer(key: KeyObject): Signer {
  return {
    async sign(header, payload) {
      await loopShare();
      const bytes = signed(header.text, payload);
      return signBytes('sha256', bytes, { key, dsaEncoding }).toString('base64url');
    },
  };
}

function encrypter(to: CryptoKey): Encrypter {
  const publicKey = KeyObject.from(to);
  return {
    encrypt(header, plaintext) {
      const once = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const { x, y } = once.publicKey.export({ format: 'jwk' });
      const text = Buffer.from(
        JSON.stringify({ ...header, epk: { x, crv: 'P-256', kty: 'EC', y } }),
      ).toString('base64url');
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = withContentKey(once.privateKey, publicKey, (key) =>
        createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES }),
      );
      cipher.setAAD(Buffer.from(text));
      const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const parts = [nonce, data, cipher.getAuthTag()].map((part) => part.toString('base64url'));
      return [text, '', ...parts].join('.');
    },
  };
}

function opener(privateKey: KeyObject): Opener {
  return {
    async decrypt(ciphertext) {
      await loopShare();
      const [text, wrapped, ...rest] = ciphertext.split('.');
      const [nonce, data, tag] = rest.map((part) => decode(part));
      if (
        rest.length !== 3 ||
        wrapped !== '' ||
        nonce.length !== NONCE_BYTES ||
        tag.length !== TAG_BYTES
      )
        throw new Error('Invalid frame');
      const { epk } = JSON.parse(decode(text).toString());
      const once = createPublicKey({ key: readWireKey(epk, false), format: 'jwk' });
      const decipher = withContentKey(privateKey, once, (key) =>
        createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES }),
      );
      decipher.setAAD(Buffer.from(text));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]);
    },
    verify(header, payload, signature, sign) {
      const key = createPublicKey({ key: readWireKey(sign, true), format: 'jwk' });
      if (
        !verifyBytes(
          'sha256',
          signed(header.text, payload),
          { key, dsaEncoding },
          decode(signature),
        )
      )
        throw new Error('Invalid signature');
    },
  };
}

/** `sign`: the secret signing key of this device, as its key file has it. */
export function nodeFrameKeys(sign: JsonWebKey): FrameKeys {
  return {
    signer: signer(createPrivateKey({ key: { ...sign }, format: 'jwk' })),
    encrypter,
    async connection() {
      const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      return {
        encrypt: readWireKey(pair.publicKey.export({ format: 'jwk' }), false),
        opener: opener(pair.privateKey),
      };
    },
  };
}
