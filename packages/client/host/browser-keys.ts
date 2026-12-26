import {
  type DeviceKeyStore,
  type NewDeviceKeys,
  publicJwk,
} from '@conduit/protocol/network/identity';
import { id as deviceId } from '@conduit/protocol/network/result';

async function publicPart(key: CryptoKey) {
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', key);
  return publicJwk.parse({ kty, crv, x, y });
}

async function generate(): Promise<NewDeviceKeys> {
  const [sign, encrypt] = await Promise.all([
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']),
    crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
  ]);
  return {
    signKey: sign.privateKey,
    decryptKey: encrypt.privateKey,
    sign: await publicPart(sign.publicKey),
    encrypt: await publicPart(encrypt.publicKey),
  };
}

type Stored = NewDeviceKeys & { id?: string };
export function createBrowserKeys(factory: IDBFactory = indexedDB): DeviceKeyStore {
  let held: string | undefined;
  let pending: NewDeviceKeys | undefined;
  // WebCrypto can outlive an IndexedDB transaction. Generate outside it, then elect one pair across tabs.
  function update(
    change: (keys: Stored | undefined) => Stored | undefined,
  ): Promise<Stored | undefined> {
    return new Promise((resolve, reject) => {
      const open = factory.open('conduit-browser', 1);
      open.onerror = () => reject(open.error);
      open.onupgradeneeded = () => open.result.createObjectStore('keys');
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('keys', 'readwrite');
        db.close();
        const store = tx.objectStore('keys');
        const read = store.get('client');
        let next: Stored | undefined;
        tx.oncomplete = () => resolve(next);
        tx.onabort = () => reject(tx.error);
        read.onsuccess = () => {
          try {
            next = change(read.result);
            if (next === read.result) return;
            if (next) store.put(next, 'client');
            else store.delete('client');
          } catch (error) {
            reject(error);
            tx.abort();
          }
        };
      };
    });
  }
  return {
    async load() {
      const keys = await update((current) => current);
      held = keys?.id;
      return keys?.id ? { id: keys.id, signKey: keys.signKey, decryptKey: keys.decryptKey } : null;
    },
    async create(kind) {
      if (kind !== 'client') throw Error('Browser cannot register an engine');
      const pair = await generate();
      const keys = await update((current) => current ?? pair);
      if (!keys) throw Error('Device creation failed');
      pending = keys;
      return keys;
    },
    async adopt(id) {
      deviceId.parse(id);
      const keys = await update((current) => {
        if (
          !current ||
          (current.id && current.id !== id) ||
          (pending && (pending.sign.x !== current.sign.x || pending.sign.y !== current.sign.y))
        )
          throw Error('Device registration changed');
        return { ...current, id };
      });
      if (!keys) throw Error('Missing device keys');
      held = id;
      return { id, signKey: keys.signKey, decryptKey: keys.decryptKey };
    },
    async clear() {
      const expected = held;
      await update((current) => (current?.id === expected ? undefined : current));
    },
  };
}
