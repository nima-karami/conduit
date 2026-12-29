import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createDesktopKeys, IdentityStorageUnavailable, secureStorage } from './desktop-keys';

it('uses the system keyring across restarts but never writes plaintext', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'conduit-device-'));
  try {
    const file = join(dir, 'keys');
    const protectedValues: string[] = [];
    const storage = {
      async encrypt(value: string) {
        return Buffer.from([protectedValues.push(value)]);
      },
      async decrypt(buffer: Buffer) {
        return protectedValues[buffer[0] - 1];
      },
    };
    const store = () => createDesktopKeys({ storage: async () => storage, file });
    const pending = await store().create('client');
    expect(await store().load()).toBeNull();
    expect((await store().create('client')).sign).toEqual(pending.sign);
    const id = crypto.randomUUID();
    await store().adopt(id, pending);
    expect(await readFile(file)).toHaveLength(1);
    vi.spyOn(storage, 'decrypt').mockRejectedValueOnce(Error('locked'));
    await expect(store().load()).rejects.toThrow();
    const loaded = await store().load();
    expect(loaded?.id).toBe(id);
    expect(loaded?.signKey.extractable).toBe(false);
    await store().clear();
    expect(await store().load()).toBeNull();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('refuses basic_text even when Electron reports encryption available', async () => {
  const storage = await secureStorage(
    {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'basic_text',
      encryptString: vi.fn(),
      decryptString: vi.fn(),
      isAsyncEncryptionAvailable: vi.fn(),
      encryptStringAsync: vi.fn(),
      decryptStringAsync: vi.fn(),
    },
    'linux',
  );
  expect(storage).toBeNull();
  const store = () => createDesktopKeys({ storage: async () => storage, file: 'unused' });
  const first = store();
  await first.adopt(crypto.randomUUID(), await first.create('client'));
  expect(await store().load()).toBeNull();
});

it('leaves an unreadable key in place until a new sign-in is finished, or the person signs out', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'conduit-device-'));
  try {
    const file = join(dir, 'keys');
    await writeFile(file, 'unreadable');
    const store = createDesktopKeys({
      file,
      storage: async () => ({
        encrypt: async () => Buffer.from('protected'),
        async decrypt() {
          throw Error('unreadable');
        },
      }),
    });
    await expect(store.load()).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('unreadable');
    const backup = `${file}.unreadable.${crypto.randomUUID()}`;
    await writeFile(backup, 'old');
    await store.create('client');
    expect(await readFile(file, 'utf8')).toBe('unreadable');
    await store.discard();
    expect(await readdir(dir)).toEqual(['keys', basename(backup)]);
    expect(await readFile(file, 'utf8')).toBe('unreadable');
    await store.clear();
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('leaves the keyring alone until there is a key to keep', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'conduit-device-'));
  try {
    const storage = vi.fn(async () => ({
      encrypt: async (text: string) => Buffer.from(text),
      decrypt: async (encrypted: Buffer) => encrypted.toString(),
    }));
    const store = createDesktopKeys({ storage, file: join(dir, 'keys') });
    expect(await store.load()).toBeNull();
    await store.clear();
    expect(storage).not.toHaveBeenCalled();
    await store.create('client');
    expect(storage).toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('never reads the macOS keychain on the main thread', async () => {
  const blocking = vi.fn();
  const storage = await secureStorage(
    {
      isEncryptionAvailable: blocking,
      getSelectedStorageBackend: blocking,
      encryptString: blocking,
      decryptString: blocking,
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (text) => Buffer.from(text),
      decryptStringAsync: async (encrypted) => ({
        result: encrypted.toString(),
        shouldReEncrypt: false,
      }),
    },
    'darwin',
  );
  const encrypted = await storage?.encrypt('keys');
  expect(encrypted && (await storage?.decrypt(encrypted))).toBe('keys');
  expect(blocking).not.toHaveBeenCalled();
});

/** A keychain that can be away, as it is at a start before the person's login has unlocked it. */
async function keychain() {
  const dir = await mkdtemp(join(tmpdir(), 'conduit-device-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'keys');
  const secure = {
    encrypt: async (text: string) => Buffer.from(`sealed ${text}`),
    decrypt: async (sealed: Buffer) => sealed.toString().slice('sealed '.length),
  };
  const state = { ready: true };
  const store = createDesktopKeys({ file, storage: async () => (state.ready ? secure : null) });
  return { file, state, store };
}
it('says that a key is out of reach, which is not the same as no key', async () => {
  const { state, store } = await keychain();
  state.ready = false;
  expect(await store.load()).toBeNull();
  state.ready = true;
  const { id } = await store.adopt(crypto.randomUUID(), await store.create('client'));
  state.ready = false;
  await expect(store.load()).rejects.toBeInstanceOf(IdentityStorageUnavailable);
  state.ready = true;
  expect((await store.load())?.id).toBe(id);
});
it.each(['given up', 'finished'])(
  'a sign-in while the key is out of reach replaces it only when finished (%s)',
  async (end) => {
    const { file, state, store } = await keychain();
    const { id } = await store.adopt(crypto.randomUUID(), await store.create('client'));
    const kept = await readFile(file, 'utf8');
    state.ready = false;
    const begun = await store.create('client');
    expect(await readFile(file, 'utf8')).toBe(kept);
    state.ready = true;
    if (end === 'given up') {
      await store.discard();
      expect((await store.load())?.id).toBe(id);
    } else {
      const next = crypto.randomUUID();
      await store.adopt(next, begun);
      expect((await store.load())?.id).toBe(next);
      expect(await readFile(file, 'utf8')).toContain(begun.sign.x);
    }
  },
);
it('a new sign-in that can only be kept in memory leaves no older one behind for the next start', async () => {
  const { file, state, store } = await keychain();
  await store.adopt(crypto.randomUUID(), await store.create('client'));
  state.ready = false;
  const next = crypto.randomUUID();
  await store.adopt(next, await store.create('client'));
  expect((await store.load())?.id).toBe(next);
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('finishes a sign-in only with the key it began with', async () => {
  const { store } = await keychain();
  const first = await store.create('client');
  await store.discard();
  const second = await store.create('client');
  await expect(store.adopt(crypto.randomUUID(), first)).rejects.toThrow('No matching sign-in');
  const id = crypto.randomUUID();
  expect((await store.adopt(id, second)).id).toBe(id);
});
it('signing out deletes the key even when what is left of a sign-in stays, and says so', async () => {
  const { file, store } = await keychain();
  await store.adopt(crypto.randomUUID(), await store.create('client'));
  // A folder of that name is one thing a plain removal can't take away.
  await mkdir(`${file}.pending`);
  await expect(store.clear()).rejects.toThrow();
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await store.load()).toBeNull();
});
