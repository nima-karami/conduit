import { rmSync } from 'node:fs';
import type { Session } from '@conduit/workspace/types';
import { afterEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { ServerFolderHealth, SUSPECT_AGAIN_MS } from './folder-health';

afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const home = testTempDir('health-home-');
  const root = testTempDir('health-root-');
  const session: Session = {
    id: 's',
    name: 's',
    agentId: 'a',
    home,
    roots: [root],
    status: 'running',
    createdAt: 0,
    lastActiveAt: 0,
  };
  const healthChanged = vi.fn();
  const health = new ServerFolderHealth({
    mgr: {
      get: () => session,
      list: () => [session],
      setFolderHealth(_, { missingRoots }) {
        const changed = missingRoots.length !== (session.missingRoots ?? []).length;
        session.missingRoots = missingRoots;
        return changed;
      },
    },
    revalidate: async () => null,
    realKeys: new Map(),
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    healthChanged,
  });
  return { root, session, health, healthChanged };
}

it('looks again at a folder that was still there right after its watch was lost', async () => {
  const { root, session, health, healthChanged } = setup();
  await health.suspect('s', root);
  expect(session.missingRoots).toEqual([]);
  rmSync(root, { recursive: true });
  await vi.advanceTimersByTimeAsync(SUSPECT_AGAIN_MS);
  await health.pending('s');
  expect(session.missingRoots).toEqual([root]);
  expect(healthChanged).toHaveBeenCalledExactlyOnceWith('s');
  health.dispose();
});

it('looks again once, and not after it was closed', async () => {
  const { root, health } = setup();
  const check = vi.spyOn(health, 'check');
  await Promise.all([health.suspect('s', root), health.suspect('s', root)]);
  expect(check).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(SUSPECT_AGAIN_MS);
  expect(check).toHaveBeenCalledTimes(3);
  await health.suspect('s', root);
  health.dispose();
  await vi.advanceTimersByTimeAsync(SUSPECT_AGAIN_MS);
  expect(check).toHaveBeenCalledTimes(4);
});
