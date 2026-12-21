import { describe, expect, it, vi } from 'vitest';
import { FOLDER_PROBE_RPC_MS, probeFolders } from '../../src/folder-probe';
import type { GitInfo } from '../../src/types';

type Probe = Parameters<typeof probeFolders>[1]['probe'];

const probe: Probe = async (raw) => {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return { reason: 'invalid-path' };
  if (raw.startsWith('/gone')) return { status: 'missing', stored: raw, key: raw };
  return { status: 'present', stored: raw.replace(/\/+$/, ''), key: raw, realKey: raw };
};

const git = (map: Record<string, GitInfo>) =>
  vi.fn(async (dir: string) => ({ info: map[dir] ?? ({ kind: 'none' } as GitInfo) }));

describe('probeFolders', () => {
  it('present repo on a branch → exists + branch', async () => {
    const interrogate = git({ '/a': { kind: 'branch', branch: 'main' } });
    expect(await probeFolders(['/a/'], { probe, interrogate })).toEqual([
      { path: '/a/', exists: true, branch: 'main' },
    ]);
    expect(interrogate).toHaveBeenCalledWith('/a');
  });

  it('detached → short sha, detached:true', async () => {
    const interrogate = git({ '/d': { kind: 'detached', sha: 'abc1234' } });
    expect(await probeFolders(['/d'], { probe, interrogate })).toEqual([
      { path: '/d', exists: true, branch: 'abc1234', detached: true },
    ]);
  });

  it('present non-repo → exists, no branch', async () => {
    expect(await probeFolders(['/plain'], { probe, interrogate: git({}) })).toEqual([
      { path: '/plain', exists: true },
    ]);
  });

  it('missing and invalid → exists:false, interrogate never called', async () => {
    const interrogate = git({});
    expect(await probeFolders(['/gone/x', 'rel', 7, '/ok'], { probe, interrogate })).toEqual([
      { path: '/gone/x', exists: false },
      { path: 'rel', exists: false },
      { path: '/ok', exists: true },
    ]);
    expect(interrogate).toHaveBeenCalledTimes(1);
  });

  it('17 paths → 16 results', async () => {
    const paths = Array.from({ length: 17 }, (_, i) => `/p${i}`);
    const r = await probeFolders(paths, { probe, interrogate: git({}) });
    expect(r).toHaveLength(16);
    expect(r.at(-1)?.path).toBe('/p15');
  });

  it('non-array → []', async () => {
    expect(await probeFolders('/a', { probe, interrogate: git({}) })).toEqual([]);
    expect(await probeFolders(undefined, { probe, interrogate: git({}) })).toEqual([]);
  });

  it('a rejected Git read leaves the folder present with an unreadable branch', async () => {
    const interrogate = vi.fn(async () => {
      throw new Error('git missing');
    });
    expect(await probeFolders(['/a'], { probe, interrogate })).toEqual([
      { path: '/a', exists: true, branchUnreadable: true },
    ]);
  });

  it('distinguishes a Git timeout from a successful non-repository result', async () => {
    const interrogate = async () => ({ info: { kind: 'none' }, failure: 'timeout' }) as const;
    expect(await probeFolders(['/a'], { probe, interrogate })).toEqual([
      { path: '/a', exists: true, branchUnreadable: true },
    ]);
  });

  it('leaves the branch blank when Git is not installed', async () => {
    const interrogate = async () => ({ info: { kind: 'none' }, failure: 'not-found' }) as const;
    expect(await probeFolders(['/a'], { probe, interrogate })).toEqual([
      { path: '/a', exists: true },
    ]);
  });

  it('returns every stalled filesystem or Git result before the host deadline', async () => {
    vi.useFakeTimers();
    try {
      const paths = Array.from({ length: 16 }, (_, i) => `/${i}`);
      const never = () => new Promise<never>(() => {});
      const result = probeFolders(paths, {
        probe: (path) =>
          path === '/0'
            ? never()
            : new Promise((resolve) => setTimeout(() => void probe(path).then(resolve), 9999)),
        interrogate: never,
      });
      const delivered = vi.fn();
      void result.then(delivered);
      await vi.advanceTimersByTimeAsync(FOLDER_PROBE_RPC_MS - 1);
      expect(delivered).toHaveBeenCalledWith([
        { path: '/0', exists: false, folderUnreadable: true },
        ...paths.slice(1).map((path) => ({ path, exists: true, branchUnreadable: true })),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
