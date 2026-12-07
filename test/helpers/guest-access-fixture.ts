import { vi } from 'vitest';
import { createGuestAccess } from '../../server/network/guest-access';
import { openLinkStore } from '../../server/network/link-store';
import type { LocalMonitorSession } from '../../server/network/monitor-publisher';
import { guestLinkRecord } from './guest-link-record';

export const monitoredGuestSession = (
  sessionId: string,
  spaceId: string | null,
): LocalMonitorSession => ({
  sessionId,
  spaceId,
  label: sessionId,
  handle: sessionId,
  agent: 'claude',
  presence: 'idle',
  messaging: 'connected',
  messageable: true,
  notices: 'typed',
  home: '/fixture/project',
  roots: [],
  attention: { attentionReason: null, completions: 0 },
  completions: 0,
  limit: null,
  status: 'running',
});

export function guestAccessFixture(sessionId = 'worker') {
  const files = new Map<string, string>();
  let fail = false;
  let writes = 0;
  const local = [monitoredGuestSession(sessionId, 'shared')];
  let spaces: ReadonlySet<string> | null = new Set(['shared', 'other']);
  const logError = vi.fn();
  let scheduled: (() => void) | undefined;
  const io = {
    read: (file: string) => files.get(file) ?? null,
    write(file: string, text: string) {
      writes++;
      if (fail) throw new Error('disk full');
      files.set(file, text);
    },
    rename(from: string, to: string) {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
  };
  const start = () => {
    const store = openLinkStore('/fixture/links.json', {
      now: Date.now,
      log: { error: logError },
      io,
    });
    return {
      store,
      access: createGuestAccess({
        store,
        log: { error: logError, info: () => {} },
        after(fn) {
          scheduled = fn;
          return () => {
            if (scheduled === fn) scheduled = undefined;
          };
        },
        activeGuestLinks: () => store.links().filter((link) => link.trust === 'guest'),
        now: Date.now,
        changed: () => {},
        audit: { record: () => {} },
        monitor: {
          sessions: () => local,
          spaceIds: () => ({ ids: spaces ?? new Set(), complete: spaces !== null }),
          requests: () => [],
          youUnread: () => 0,
          ownerPresence: () => 'here',
          agents: () => [],
        },
      }),
      guest() {
        const record = store.get('m-aabbccdd');
        if (record?.trust !== 'guest') throw new Error('expected guest');
        return record;
      },
    };
  };
  const host = start();
  host.store.put(guestLinkRecord());
  host.access.setSpaceLevel(host.guest(), 'shared', 'tasks', true);
  host.access.reconcile();
  return {
    ...host,
    start,
    local,
    logError,
    writeCount: () => writes,
    runRetry() {
      const fn = scheduled;
      scheduled = undefined;
      fn?.();
    },
    failWrites: (value: boolean) => {
      fail = value;
    },
    spaces: (value: ReadonlySet<string> | null) => {
      spaces = value;
    },
  };
}
