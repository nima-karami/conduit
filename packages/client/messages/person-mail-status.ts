import {
  type PersonMailRequest,
  personMailPartId,
} from '@conduit/protocol/network/person-mail-request';
import type { NetworkResult } from '@conduit/protocol/network/result';
import type { NetworkStore } from '../shell/seams';

export type MailReceipt = {
  id: string;
  to: string;
  agent: string;
  machine: string;
  state: 'waiting' | 'undelivered';
  parts: string[];
  text?: string;
};

export type QueuePersonMail = (
  request: PersonMailRequest,
  names: Pick<MailReceipt, 'agent' | 'machine'>,
) => Promise<NetworkResult<unknown>>;

export function createPersonMailStatus() {
  let prefix: string | undefined;
  let receipts: MailReceipt[] = [];
  let bound: NetworkStore | undefined;
  let ready: (() => Promise<boolean>) | undefined;
  const listeners = new Set<() => void>();
  const reflect = (rows: MailReceipt[]) => {
    receipts = rows;
    for (const listener of listeners) listener();
  };
  function read(): MailReceipt[] {
    const scope = prefix;
    if (!scope) return [];
    try {
      return Object.keys(localStorage).flatMap((key) => {
        if (!key.startsWith(scope)) return [];
        try {
          const value: MailReceipt = JSON.parse(localStorage.getItem(key) ?? 'null');
          return value &&
            typeof value.id === 'string' &&
            typeof value.to === 'string' &&
            typeof value.agent === 'string' &&
            typeof value.machine === 'string' &&
            Array.isArray(value.parts) &&
            value.parts.every((part) => typeof part === 'string') &&
            (value.state === 'waiting' || value.state === 'undelivered') &&
            key === scope + value.id
            ? [value]
            : [];
        } catch {
          return [];
        }
      });
    } catch {
      return [];
    }
  }
  function write(row: MailReceipt) {
    if (!prefix) return;
    try {
      // Bodies stay in the composing renderer, never in the receipt's persistent metadata.
      const { text: _text, ...receipt } = row;
      localStorage.setItem(prefix + row.id, JSON.stringify(receipt));
    } catch {
      // The Cloud still owns the queued letter when storage is unavailable.
    }
  }
  function remove(id: string) {
    if (!prefix) return;
    try {
      localStorage.removeItem(prefix + id);
    } catch {
      // The visible list can still be updated for this window.
    }
  }
  const refresh = () => {
    const byId = new Map(receipts.map((row) => [row.id, row]));
    for (const row of read()) byId.set(row.id, { ...byId.get(row.id), ...row });
    reflect([...byId.values()]);
  };
  function connect(store: NetworkStore, person: string) {
    if (!store.personMail) return () => {};
    bound = store;
    const abort = new AbortController();
    const { signal } = abort;
    let polling = false;
    let initializing: Promise<boolean> | undefined;
    ready = () => {
      if (prefix) return Promise.resolve(true);
      initializing ??= (async () => {
        const account = await store.cloud.call('GET account', { signal });
        if (!account.ok || signal.aborted || account.value.id !== person) return false;
        const device = account.value.devices.find((row) => row.current)?.id;
        if (!device) return false;
        prefix = JSON.stringify(['conduit-mail', store.origin, person, device]) + '/';
        refresh();
        return true;
      })().finally(() => {
        initializing = undefined;
      });
      return initializing;
    };
    async function poll() {
      if (polling || signal.aborted || store.status() !== 'online') return;
      polling = true;
      try {
        if (!(await ready?.()) || signal.aborted) return;
        if (!receipts.some(({ state }) => state === 'waiting')) return;
        const result = await store.cloud.call('GET mail/returned', { signal });
        if (!result.ok || signal.aborted || !result.value.length) return;
        const byId = new Map(receipts.map((row) => [row.id, row]));
        for (const row of read()) byId.set(row.id, { ...byId.get(row.id), ...row });
        const returned = new Map(result.value.map((row) => [row.id, row.why]));
        const seen = new Set<string>();
        const updates = new Map<string, MailReceipt | null>();
        for (const [id, row] of byId) {
          const why = returned.get(id);
          const parts = row.parts.filter((part) => returned.has(part));
          if (!why && !parts.some((part) => returned.get(part) === 'key_changed')) continue;
          if (why) seen.add(id);
          for (const part of parts) seen.add(part);
          updates.set(id, why === 'delivered' ? null : { ...row, state: 'undelivered' });
        }
        if (!seen.size) return;
        const ack = await store.cloud.call('POST mail/ack', { body: { ids: [...seen] }, signal });
        if (!ack.ok || signal.aborted) return;
        const current = new Map(receipts.map((row) => [row.id, row]));
        for (const row of read()) current.set(row.id, { ...current.get(row.id), ...row });
        for (const [id, row] of updates) {
          if (row && current.has(id)) {
            write(row);
            current.set(id, row);
          } else if (!row) {
            remove(id);
            current.delete(id);
          }
        }
        reflect([...current.values()]);
      } finally {
        polling = false;
      }
    }
    const update = () => {
      if (store.status() === 'signed-out') {
        for (const { id } of read()) remove(id);
        prefix = undefined;
        reflect([]);
      } else void poll();
    };
    const storage = (event: StorageEvent) => {
      if (prefix && event.key?.startsWith(prefix)) {
        const id = event.key.slice(prefix.length);
        if (event.newValue === null) reflect(receipts.filter((row) => row.id !== id));
        else refresh();
      }
    };
    const off = store.subscribe(update);
    window.addEventListener('storage', storage);
    const timer = setInterval(() => void poll(), 3000);
    void poll();
    return () => {
      update();
      abort.abort();
      off();
      clearInterval(timer);
      window.removeEventListener('storage', storage);
      prefix = undefined;
      bound = undefined;
      ready = undefined;
      reflect([]);
    };
  }
  const queue: QueuePersonMail = async (request, names) => {
    const store = bound;
    /** Not ready yet, or replaced by a newer one, is no sign-out. */
    const whyNot = () =>
      !store || store.status() === 'signed-out' ? 'signed_out' : 'cloud_unreachable';
    if (!store || !(await ready?.()) || store !== bound) return { ok: false, error: whyNot() };
    const parts = await Promise.all(
      request.parts.map(({ message, file, index }) => personMailPartId(message, file, index)),
    );
    const result = await store?.personMail?.(request);
    if (!result) return { ok: false, error: whyNot() };
    if (result.ok && store === bound && store?.status() !== 'signed-out') {
      const row: MailReceipt = {
        id: request.send.message,
        to: request.to,
        ...names,
        parts,
        text: request.send.text,
        state: 'waiting',
      };
      write(row);
      reflect([...receipts.filter(({ id }) => id !== row.id), row]);
    }
    return result;
  };
  return {
    connect,
    queue,
    snapshot: () => receipts,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dismiss(id: string) {
      remove(id);
      reflect(receipts.filter((row) => row.id !== id));
    },
  };
}
