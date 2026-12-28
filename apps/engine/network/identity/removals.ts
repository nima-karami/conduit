import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import {
  type CloudCaller,
  type CloudCallerHooks,
  createCloudCaller,
  requestAdmission,
} from '@conduit/protocol/network/cloud-caller';
import type { DeviceKeys } from '@conduit/protocol/network/identity';
import { signEngineRemoval } from '@conduit/protocol/network/verify';
import { reconnectDelay } from '@conduit/protocol/reconnect';
import {
  openReplaceableDatabase,
  repairPrivateStorage,
  storageCheckTimedOut,
  UnsafePrivateStorage,
  windowsCheckReady,
} from '../private-storage';

export class RemovalStorageError extends Error {}
const name = 'removals.sqlite';
const purpose = 'engine removals';
const suffixes = ['', '-wal', '-shm', '-journal'];

function openQueue(dir: string, onDamage: (unsafe?: true) => void) {
  let db: ReturnType<typeof openReplaceableDatabase> | undefined;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    repairPrivateStorage(dir, true, purpose);
    const damaged = `removals.${randomUUID()}.damaged.sqlite`;
    const present = suffixes.filter((suffix) =>
      lstatSync(join(dir, name + suffix), { throwIfNoEntry: false }),
    );
    try {
      for (const suffix of present) repairPrivateStorage(join(dir, name + suffix), false, purpose);
    } catch (error) {
      if (!(error instanceof UnsafePrivateStorage)) throw error;
      for (const suffix of present)
        renameSync(join(dir, name + suffix), join(dir, damaged + suffix));
      onDamage(true);
    }
    db = openReplaceableDatabase(dir, name, purpose, onDamage, damaged);
    db.exec(
      'CREATE TABLE IF NOT EXISTS removals (origin TEXT, device TEXT, proof TEXT, PRIMARY KEY(origin, device))',
    );
    db.prepare('SELECT origin,device,proof FROM removals LIMIT 1').get();
    return db;
  } catch (cause) {
    db?.close();
    throw new RemovalStorageError('Cannot read removals.sqlite. Networking is disabled.', {
      cause,
    });
  }
}
export function createRemovals(
  dir: string,
  origin: string,
  cloud: CloudCaller,
  hooks: CloudCallerHooks | undefined,
  late: { failed(error: unknown): void; opened(): void },
) {
  let recovered = false;
  let unsafe = false;
  let opened: ReturnType<typeof openQueue> | undefined;
  const stop = new AbortController();
  function open() {
    opened = openQueue(dir, (unsafeStorage) => {
      recovered = true;
      unsafe ||= unsafeStorage === true;
    });
  }
  function queue() {
    if (!opened) throw new RemovalStorageError('removals.sqlite is not open yet');
    return opened;
  }
  /** Only a check that ran out of time is tried again. Any other answer keeps the queue closed. */
  async function openLater(error: unknown) {
    for (let last = error; !opened; ) {
      late.failed(last);
      if (!storageCheckTimedOut(last)) return;
      await windowsCheckReady(stop.signal);
      if (stop.signal.aborted) return;
      try {
        open();
      } catch (next) {
        last = next;
      }
    }
    late.opened();
    schedule();
  }
  try {
    open();
  } catch (error) {
    if (!storageCheckTimedOut(error)) throw error;
    void openLater(error);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flight: Promise<void> | undefined;
  let attempts = 0;
  const preparing = new Set<string>();
  const day = 24 * 60 * 60 * 1000;
  let deadline = Date.now() + day;
  function tryStorage(run: () => void) {
    try {
      run();
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ERR_SQLITE_ERROR') throw error;
      return false;
    }
  }
  let blocked: string | undefined;
  let cursor = 0;
  function pending() {
    if (!opened) return false;
    if (blocked || preparing.size) return true;
    let queued = true;
    tryStorage(() => {
      queued = !!queue()
        .prepare('SELECT 1 FROM removals WHERE origin=? AND proof IS NOT NULL')
        .get(origin);
    });
    return queued;
  }
  function done(device: string) {
    if (!stop.signal.aborted)
      queue().prepare('DELETE FROM removals WHERE origin=? AND device=?').run(origin, device);
  }
  async function retry() {
    const row = queue()
      .prepare(
        'SELECT rowid,device,proof FROM removals WHERE origin=? AND proof IS NOT NULL AND device<>? ORDER BY rowid<=?,rowid LIMIT 1',
      )
      .get(origin, blocked ?? '', cursor);
    if (!row) return;
    const device = String(row.device);
    // Let a later request through even when one removal keeps failing.
    cursor = Number(row.rowid);
    const result = await cloud.call('POST engine-removals', {
      body: { device, proof: String(row.proof) },
      signal: stop.signal,
    });
    if (result.ok || result.error === 'no_access') {
      done(device);
      attempts = 0;
    } else attempts++;
  }
  function canRetry() {
    if (!opened || stop.signal.aborted || flight || preparing.size) return false;
    // A locked read should back off just like a failed delivery.
    let retryable = true;
    tryStorage(() => {
      retryable = !!queue()
        .prepare('SELECT 1 FROM removals WHERE origin=? AND proof IS NOT NULL AND device<>?')
        .get(origin, blocked ?? '');
    });
    return retryable;
  }
  function attempt() {
    if (!canRetry()) return flight;
    flight = retry()
      .catch(() => {
        attempts++;
      })
      .finally(() => {
        flight = undefined;
        schedule();
      });
    return flight;
  }
  function schedule() {
    if (timer || !canRetry()) return;
    timer = setTimeout(() => {
      timer = undefined;
      attempt();
    }, reconnectDelay(attempts));
    timer.unref();
  }
  return {
    ready: () => !!opened,
    recovered: () => recovered,
    unsafe: () => unsafe,
    pending,
    keepingAlive: () => Date.now() < deadline && pending(),
    attempt,
    contains(device: string) {
      return !!queue()
        .prepare('SELECT 1 FROM removals WHERE origin=? AND device=?')
        .get(origin, device);
    },
    // Record intent before local cleanup. On restart a matching membership must
    // finish signing and erasing its keys before it can ever reconnect.
    begin(device: string) {
      if (
        !opened ||
        !tryStorage(() => {
          if (!pending()) deadline = Date.now() + day;
          queue()
            .prepare('INSERT OR IGNORE INTO removals(origin,device) VALUES(?,?)')
            .run(origin, device);
        })
      )
        return false;
      preparing.add(device);
      blocked = undefined;
      return true;
    },
    discardUnsigned(device?: string) {
      if (device) preparing.delete(device);
      blocked = undefined;
      if (!opened) return;
      tryStorage(() =>
        queue().prepare('DELETE FROM removals WHERE origin=? AND proof IS NULL').run(origin),
      );
      schedule();
    },
    defer(device: string) {
      preparing.delete(device);
      blocked = device;
      schedule();
    },
    async prepare(keys: DeviceKeys) {
      const proof = await signEngineRemoval(origin, keys.id, keys.signKey);
      return tryStorage(() =>
        queue()
          .prepare('UPDATE removals SET proof=? WHERE origin=? AND device=?')
          .run(proof, origin, keys.id),
      );
    },
    async send(keys: DeviceKeys) {
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
      try {
        const admission = await requestAdmission(cloud, origin, keys, signal);
        if (!admission.ok) return;
        const token = async () => admission.value.token;
        const caller = createCloudCaller({ origin, token, ...hooks });
        if ((await caller.call('DELETE engine', { signal })).ok) done(keys.id);
      } catch {
        attempts++;
      } finally {
        preparing.delete(keys.id);
        schedule();
      }
    },
    close() {
      stop.abort();
      clearTimeout(timer);
      opened?.close();
    },
  };
}
