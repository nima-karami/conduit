import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFrameKeys } from '@conduit/node-support/frame-keys';
import {
  type DeviceKeyStore,
  type NewDeviceKeys,
  publicJwk,
} from '@conduit/protocol/network/identity';
import { compactJws, digest, id } from '@conduit/protocol/network/result';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { z } from 'zod';
import {
  ownerOnly,
  repairFolderAndCheckFiles,
  repairPrivateStorage,
  UnsafePrivateStorage,
} from '../private-storage';

const privateJwk = publicJwk.extend({ d: digest });
const stored = z.strictObject({
  sign: privateJwk,
  encrypt: privateJwk,
  id: id.optional(),
  membership: z.strictObject({ origin: z.url(), person: id }).optional(),
  certificate: compactJws.optional(),
});
type Stored = z.infer<typeof stored>;
export class DamagedDeviceKeys extends Error {}
export class UnreadableDeviceKeys extends Error {}
async function generate(name: 'ECDSA' | 'ECDH') {
  const pair = await crypto.subtle.generateKey(
    { name, namedCurve: 'P-256' },
    true,
    name === 'ECDSA' ? ['sign', 'verify'] : ['deriveBits'],
  );
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return privateJwk.parse({ kty, crv, x, y, d });
}
async function openKeys(data: Stored): Promise<NewDeviceKeys> {
  const { d: signSecret, ...sign } = data.sign;
  const { d: encryptSecret, ...encrypt } = data.encrypt;
  const [signKey, decryptKey] = await Promise.all([
    crypto.subtle.importKey(
      'jwk',
      { ...sign, d: signSecret },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    ),
    crypto.subtle.importKey(
      'jwk',
      { ...encrypt, d: encryptSecret },
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    ),
  ]).catch((error: unknown) => {
    if (
      error instanceof Error &&
      (error.name === 'DataError' ||
        error.name === 'InvalidAccessError' ||
        ('code' in error && error.code === 'ERR_CRYPTO_INVALID_JWK'))
    )
      throw new DamagedDeviceKeys('Invalid device key data', { cause: error });
    throw error;
  });
  return { sign, encrypt, signKey, decryptKey, frames: nodeFrameKeys(data.sign) };
}
export interface EngineKeyStore extends DeviceKeyStore {
  validate(): Promise<void>;
  membership(): Pick<Stored, 'id' | 'membership' | 'certificate'> | null;
  bind(
    id: string,
    certificate: string,
    membership: NonNullable<Stored['membership']>,
  ): Promise<void>;
}
export function createEngineKeyStore(dir: string): EngineKeyStore {
  const name = 'device.json',
    file = join(dir, name);
  let queue = Promise.resolve();
  function serialize<T>(run: () => Promise<T>) {
    const next = queue.then(run);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  function read() {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      repairFolderAndCheckFiles(dir, [name], 'identity');
    } catch (error) {
      if (!(error instanceof UnsafePrivateStorage)) throw error;
      // Only an unsafe file counts as damaged keys, so an unsafe folder fails here again.
      repairPrivateStorage(dir, true, 'identity');
      throw new DamagedDeviceKeys('Unsafe device key file', { cause: error });
    }
    let bytes: string;
    try {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return null;
      ownerOnly(file, false, 'identity');
      if (
        stat.size > 32768 ||
        stat.nlink !== 1 ||
        (process.platform !== 'win32' && (stat.mode & 0o400) === 0)
      )
        throw new DamagedDeviceKeys('Invalid device key file');
      bytes = readFileSync(file, 'utf8');
    } catch (error) {
      if (error instanceof UnsafePrivateStorage)
        throw new DamagedDeviceKeys('Unsafe device key file', { cause: error });
      if (
        error instanceof Error &&
        'code' in error &&
        ['EACCES', 'EPERM'].includes(String(error.code))
      )
        throw new UnreadableDeviceKeys('Unreadable device key file', { cause: error });
      throw error;
    }
    try {
      return stored.parse(JSON.parse(bytes));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof z.ZodError)
        throw new DamagedDeviceKeys('Invalid device key file', { cause: error });
      throw error;
    }
  }
  function save(data: Stored) {
    atomicWriteFileSync(file, JSON.stringify(stored.parse(data)), undefined, {
      mode: 0o600,
      syncData: true,
    });
  }
  async function adopt(device: string, certificate?: string, membership?: Stored['membership']) {
    const data = read();
    if (!data || (data.id && data.id !== device)) throw new Error('Engine identity mismatch');
    const { signKey, decryptKey, frames } = await openKeys(data);
    // Persist the binding and certificate together so a crash cannot leave half an enrollment.
    save({
      ...data,
      id: device,
      membership: membership ?? data.membership,
      certificate: certificate ?? data.certificate,
    });
    return { id: device, signKey, decryptKey, frames };
  }
  return {
    validate: () =>
      serialize(async () => {
        const data = read();
        if (data) await openKeys(data);
      }),
    load: () =>
      serialize(async () => {
        const data = read();
        if (!data?.id) return null;
        const { signKey, decryptKey, frames } = await openKeys(data);
        return { id: data.id, signKey, decryptKey, frames };
      }),
    create: (kind) =>
      serialize(async () => {
        if (kind !== 'engine') throw new Error('Expected engine keys');
        const data = read();
        if (data) return openKeys(data);
        const [sign, encrypt] = await Promise.all([generate('ECDSA'), generate('ECDH')]);
        const keys = await openKeys({ sign, encrypt });
        save({ sign, encrypt });
        return keys;
      }),
    adopt: (device) => serialize(() => adopt(device)),
    membership: () => {
      const data = read();
      if (!data) return null;
      const { id, membership, certificate } = data;
      return { id, membership, certificate };
    },
    bind: (device, certificate, membership) =>
      serialize(async () => {
        await adopt(device, certificate, membership);
      }),
    clear: () =>
      serialize(async () => {
        if (!lstatSync(dir, { throwIfNoEntry: false })) return;
        repairPrivateStorage(dir, true, 'identity');
        rmSync(file, { force: true, recursive: true });
      }),
  };
}
