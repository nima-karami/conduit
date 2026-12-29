import { randomUUID } from 'node:crypto';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { nodeFrameKeys } from '@conduit/node-support/frame-keys';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import { type DeviceKeyStore, publicJwk } from '@conduit/protocol/network/identity';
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
  return { signKey, decryptKey, frames: nodeFrameKeys(sign) };
}
export function createDesktopKeys({
  storage,
  file,
}: {
  /** Null keeps the keys in memory only. */
  storage: (() => Promise<Storage | null>) | null;
  file: string;
}): DeviceKeyStore {
  let memory: Saved | undefined;
  async function read(): Promise<Saved | undefined> {
    if (!storage || memory) return memory;
    try {
      const encrypted = await readFile(file);
      const secure = await storage();
      if (!secure) return;
      try {
        const saved: Saved = JSON.parse(await secure.decrypt(encrypted));
        if (saved.id !== undefined) deviceId.parse(saved.id);
        await importPair(saved);
        return saved;
      } catch {
        throw new ChannelClosed('invalid');
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw error;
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
  async function save(keys: Saved) {
    const secure = await storage?.();
    if (!secure) {
      memory = keys;
      return;
    }
    const temp = `${file}.${randomUUID()}`;
    try {
      await writeFile(temp, await secure.encrypt(JSON.stringify(keys)), {
        flag: 'wx',
        mode: 0o600,
      });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }
  return {
    async load() {
      const saved = await read();
      if (!saved?.id) return null;
      return { id: deviceId.parse(saved.id), ...(await importPair(saved)) };
    },
    async create(kind) {
      if (kind !== 'client') throw Error('Only the engine creates engine keys');
      // Only an explicit sign-in may replace an unreadable file. Save swaps it atomically.
      const saved = await read().catch((error) => {
        if (error instanceof ChannelClosed && error.code === 'invalid') return undefined;
        throw error;
      });
      if (saved?.id) throw Error('Already signed in');
      const keys = saved ?? { sign: await generate('ECDSA'), encrypt: await generate('ECDH') };
      if (!saved) await save(keys);
      await clearBackups();
      return {
        sign: publicPart(keys.sign),
        encrypt: publicPart(keys.encrypt),
        ...(await importPair(keys)),
      };
    },
    async adopt(id) {
      deviceId.parse(id);
      const saved = await read();
      if (!saved || (saved.id && saved.id !== id)) throw Error('No matching sign-in');
      const keys = await importPair(saved);
      await save({ ...saved, id });
      return { id, ...keys };
    },
    async clear() {
      memory = undefined;
      if (storage) await rm(file, { force: true });
      await clearBackups();
    },
  };
}
