import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDesktopKeys, secureStorage } from './desktop-keys';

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
    await store().adopt(id);
    expect(await readFile(file)).toHaveLength(1);
    vi.spyOn(storage, 'decrypt').mockRejectedValueOnce(Error('locked'));
    await expect(store().load()).rejects.toThrow();
    const loaded = await store().load();
    expect(loaded?.id).toBe(id);
    expect(loaded?.signKey.extractable).toBe(false);
    expect(loaded?.frames).toBeDefined();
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
  await first.create('client');
  await first.adopt(crypto.randomUUID());
  expect(await store().load()).toBeNull();
});

it('leaves unreadable keys in place until explicit sign-in or sign-out', async () => {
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
    expect(await readdir(dir)).toEqual(['keys']);
    await writeFile(backup, 'old');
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
