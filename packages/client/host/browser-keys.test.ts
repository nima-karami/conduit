import { IDBFactory } from 'fake-indexeddb';
import { expect, it } from 'vitest';
import { createBrowserKeys } from './browser-keys';

it('the private key cannot be exported, even after reloading the site', async () => {
  const db = new IDBFactory();
  const store = createBrowserKeys(db);
  const pending = await store.create('client');
  expect(await store.load()).toBeNull();
  const reopened = createBrowserKeys(db);
  expect((await reopened.create('client')).sign).toEqual(pending.sign);
  const id = crypto.randomUUID();
  await reopened.adopt(id);
  const saved = await store.load();
  expect(saved?.id).toBe(id);
  if (!saved) throw Error();
  for (const key of [saved.signKey, saved.decryptKey]) {
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('jwk', key)).rejects.toThrow();
  }
});
it('clearing site data makes a new device, not an error', async () => {
  const db = new IDBFactory();
  const store = createBrowserKeys(db);
  const before = await store.create('client');
  await store.adopt(crypto.randomUUID());
  await new Promise<void>((resolve, reject) => {
    const drop = db.deleteDatabase('conduit-browser');
    drop.onsuccess = () => resolve();
    drop.onerror = () => reject(drop.error);
    drop.onblocked = () => reject(Error('Database still open'));
  });
  expect(await store.load()).toBeNull();
  expect((await store.create('client')).sign).not.toEqual(before.sign);
});
it('two tabs agree on the pending device and cannot rebind it', async () => {
  const db = new IDBFactory();
  const [a, b] = await Promise.all([
    createBrowserKeys(db).create('client'),
    createBrowserKeys(db).create('client'),
  ]);
  expect(a.encrypt).toEqual(b.encrypt);
  const store = createBrowserKeys(db);
  await store.adopt(crypto.randomUUID());
  await expect(store.adopt(crypto.randomUUID())).rejects.toThrow();
  await store.clear();
  expect(await store.load()).toBeNull();
});
it('a late certificate cannot adopt another tab’s replacement keys', async () => {
  const db = new IDBFactory();
  const original = createBrowserKeys(db);
  const next = createBrowserKeys(db);
  await original.create('client');
  await next.clear();
  await next.create('client');
  await expect(original.adopt(crypto.randomUUID())).rejects.toThrow();
  expect(await next.load()).toBeNull();
});
it('a late sign-out does not erase a replacement device from another tab', async () => {
  const db = new IDBFactory();
  const a = createBrowserKeys(db);
  const b = createBrowserKeys(db);
  await a.create('client');
  await a.adopt(crypto.randomUUID());
  await b.load();
  await b.clear();
  await b.create('client');
  const next = crypto.randomUUID();
  await b.adopt(next);
  await a.clear();
  expect((await b.load())?.id).toBe(next);
});
