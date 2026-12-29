import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  type DeviceKeyStore,
  type NewDeviceKeys,
  publicJwk,
} from '@conduit/protocol/network/identity';
import { id as deviceId } from '@conduit/protocol/network/result';
import type { SafeStorage } from 'electron';

type Storage = {
  encrypt(text: string): Promise<Buffer>;
  decrypt(encrypted: Buffer): Promise<string>;
};
/**
 * Asked only once there is a key to keep: macOS may want the person's password for its keychain
 * after every update, and a caller that waits for that on the main thread shows no window.
 */
export async function secureStorage(
  storage: Pick<
    SafeStorage,
    | 'isEncryptionAvailable'
    | 'getSelectedStorageBackend'
    | 'encryptString'
    | 'decryptString'
    | 'isAsyncEncryptionAvailable'
    | 'encryptStringAsync'
    | 'decryptStringAsync'
  >,
  system = process.platform,
): Promise<Storage | null> {
  if (system === 'darwin') {
    if (!(await storage.isAsyncEncryptionAvailable())) return null;
    return {
      encrypt: (text) => storage.encryptStringAsync(text),
      decrypt: async (encrypted) => (await storage.decryptStringAsync(encrypted)).result,
    };
  }
  if (!storage.isEncryptionAvailable()) return null;
  if (system === 'linux' && ['basic_text', 'unknown'].includes(storage.getSelectedStorageBackend()))
    return null;
  return {
    encrypt: async (text) => storage.encryptString(text),
    decrypt: async (encrypted) => storage.decryptString(encrypted),
  };
}
type Saved = { id?: string; sign: JsonWebKey; encrypt: JsonWebKey };
async function generate(name: 'ECDSA' | 'ECDH') {
  const pair = await crypto.subtle.generateKey(
    { name, namedCurve: 'P-256' },
    true,
    name === 'ECDSA' ? ['sign', 'verify'] : ['deriveBits'],
  );
  return crypto.subtle.exportKey('jwk', pair.privateKey);
}
function publicPart({ kty, crv, x, y }: JsonWebKey) {
  return publicJwk.parse({ kty, crv, x, y });
}
async function importPair({ sign, encrypt }: Saved) {
  const signKey = await crypto.subtle.importKey(
    'jwk',
    sign,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const decryptKey = await crypto.subtle.importKey(
    'jwk',
    encrypt,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
  return { signKey, decryptKey };
}
/** There is a key, and it can't be read now: the keychain is locked, not started yet, or no longer knows it. */
export class IdentityStorageUnavailable extends Error {}
export type DesktopKeyStore = Omit<DeviceKeyStore, 'adopt'> & {
  /** `created` is what `create` gave this sign-in. Another one may have begun since. */
  adopt(id: string, created: Pick<NewDeviceKeys, 'sign'>): ReturnType<DeviceKeyStore['adopt']>;
  /** Gives up the sign-in that `create` began. A key from an earlier one stays. */
  discard(): Promise<void>;
};
export function createDesktopKeys({
  storage,
  file,
}: {
  /** Null keeps the keys in memory only. */
  storage: (() => Promise<Storage | null>) | null;
  file: string;
}): DesktopKeyStore {
  // A sign-in has its own place until it is finished, so nothing it does can cost the key there was.
  const pendingFile = `${file}.pending`;
  let memory: Saved | undefined;
  let pending: Saved | undefined;
  async function read(from: string): Promise<Saved | undefined> {
    if (!storage) return;
    try {
      const encrypted = await readFile(from);
      const secure = await storage();
      if (!secure) throw new IdentityStorageUnavailable();
      const saved: Saved = JSON.parse(await secure.decrypt(encrypted));
      if (saved.id !== undefined) deviceId.parse(saved.id);
      await importPair(saved);
      return saved;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw new IdentityStorageUnavailable(undefined, { cause: error });
    }
  }
  async function clearBackups() {
    if (!storage) return;
    const prefix = `${basename(file)}.unreadable.`;
    for (const name of await readdir(dirname(file))) {
      if (name.startsWith(prefix) && deviceId.safeParse(name.slice(prefix.length)).success)
        await rm(join(dirname(file), name), { force: true });
    }
  }
  /** False: there is nowhere safe to write it. */
  async function save(to: string, keys: Saved) {
    const secure = await storage?.();
    if (!secure) return false;
    const temp = `${to}.${randomUUID()}`;
    try {
      await writeFile(temp, await secure.encrypt(JSON.stringify(keys)), {
        flag: 'wx',
        mode: 0o600,
      });
      await rename(temp, to);
    } finally {
      await rm(temp, { force: true });
    }
    return true;
  }
  async function discard() {
    pending = undefined;
    if (storage) await rm(pendingFile, { force: true });
  }
  return {
    discard,
    async load() {
      const saved = memory ?? (await read(file));
      if (!saved?.id) return null;
      return { id: deviceId.parse(saved.id), ...(await importPair(saved)) };
    },
    async create(kind) {
      if (kind !== 'client') throw Error('Only the engine creates engine keys');
      // Only a sign-in that is finished replaces a key that can't be read.
      const current = memory ?? (await read(file).catch(() => undefined));
      if (current?.id) throw Error('Already signed in');
      // One that was begun and can't be read is begun again.
      const begun = pending ?? (await read(pendingFile).catch(() => undefined));
      const keys = begun ?? { sign: await generate('ECDSA'), encrypt: await generate('ECDH') };
      if (!begun && !(await save(pendingFile, keys))) pending = keys;
      return {
        sign: publicPart(keys.sign),
        encrypt: publicPart(keys.encrypt),
        ...(await importPair(keys)),
      };
    },
    async adopt(id, created) {
      deviceId.parse(id);
      const begun = pending ?? (await read(pendingFile));
      if (begun?.sign.x !== created.sign.x || begun.sign.y !== created.sign.y)
        throw Error('No matching sign-in');
      const keys = await importPair(begun);
      const adopted = { ...begun, id };
      if (await save(file, adopted)) memory = undefined;
      else {
        // Left there, whoever was signed in before would be again at the next start.
        if (storage) await rm(file, { force: true });
        memory = adopted;
      }
      await discard()
        .then(clearBackups)
        // Signed in by now. What is left over is cleared by the next sign-out.
        .catch(() => {});
      return { id, ...keys };
    },
    async clear() {
      memory = undefined;
      // The key itself first, and what is left over can't keep it.
      const steps = [
        async () => {
          if (storage) await rm(file, { force: true });
        },
        discard,
        clearBackups,
      ];
      const failures: unknown[] = [];
      for (const step of steps) await step().catch((error) => failures.push(error));
      if (failures.length) throw failures[0];
    },
  };
}
