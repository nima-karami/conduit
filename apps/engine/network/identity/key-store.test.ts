import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createEngineKeyStore } from './key-store';

it('persists pending keys across restart and binds only once', async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'engine-keys-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const store = createEngineKeyStore(dir);
  expect(await store.load()).toBeNull();
  const [keys, concurrent] = await Promise.all([store.create('engine'), store.create('engine')]);
  expect(concurrent.sign).toEqual(keys.sign);
  expect(keys.signKey.extractable).toBe(false);
  expect(keys.decryptKey.extractable).toBe(false);
  expect(keys.frames).toBeDefined();
  expect(keys.sign).not.toEqual(keys.encrypt);
  expect(await store.load()).toBeNull();
  const reopened = createEngineKeyStore(dir);
  expect((await reopened.create('engine')).encrypt).toEqual(keys.encrypt);
  const id = randomUUID();
  expect((await reopened.adopt(id)).id).toBe(id);
  expect((await createEngineKeyStore(dir).load())?.id).toBe(id);
  expect((await createEngineKeyStore(dir).load())?.frames).toBeDefined();
  await expect(reopened.adopt(randomUUID())).rejects.toThrow();
  if (process.platform !== 'win32')
    expect(statSync(join(dir, readdirSync(dir)[0])).mode & 0o777).toBe(0o600);
  await reopened.clear();
  expect(await reopened.load()).toBeNull();
  expect((await reopened.create('engine')).sign).not.toEqual(keys.sign);
});
it('refuses damaged storage and unsafe permissions without overwriting keys', async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'engine-keys-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const store = createEngineKeyStore(dir);
  await store.create('engine');
  const file = join(dir, readdirSync(dir)[0]);
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644);
    await expect(createEngineKeyStore(dir).create('engine')).rejects.toThrow();
    chmodSync(file, 0o600);
  }
  writeFileSync(file, '{}');
  await expect(createEngineKeyStore(dir).create('engine')).rejects.toThrow();
});
