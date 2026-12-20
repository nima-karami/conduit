import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../helpers/clean-git-env';
import { runGitBin } from '../../src/git-exec';
import {
  __resetGitAvailableForTest,
  getGitInfo,
  interrogateGit,
  isDirty,
  listBranches,
  listRefs,
  parseRefList,
  parseRemoteList,
  switchBranch,
} from '../../src/git-info';

vi.mock('../../src/git-exec', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/git-exec')>();
  return { ...original, runGitBin: vi.fn(original.runGitBin) };
});

/**
 * Host integration test for getGitInfo. Each case seeds a throwaway git repo in the
 * OS temp dir (NEVER the project repo) into a known state — branch, detached, bare,
 * unborn, worktree, dirty, mid-rebase — and asserts the derived GitInfo. Skips
 * entirely if git is unavailable.
 */

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const GIT_AVAILABLE = hasGit();
const d = GIT_AVAILABLE ? describe : describe.skip;

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();
}

function gitInit(root: string, branch = 'main'): void {
  // -b may be unsupported on very old git; fall back to symbolic-ref afterwards.
  try {
    execFileSync('git', ['init', '-b', branch], { cwd: root, stdio: 'ignore' });
  } catch {
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], {
      cwd: root,
      stdio: 'ignore',
    });
  }
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root, stdio: 'ignore' });
}

function commit(root: string, file = 'a.txt', body = 'one\n', msg = 'init'): void {
  fs.writeFileSync(path.join(root, file), body);
  execFileSync('git', ['add', '-A'], { cwd: root, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', msg], { cwd: root, stdio: 'ignore' });
}

const tmps: string[] = [];
function mkTmp(): string {
  const p = fs.mkdtempSync(path.join(os.tmpdir(), 'conduit-gitinfo-'));
  tmps.push(p);
  return p;
}

d(
  'getGitInfo (real git on scratch repos)',
  () => {
    beforeEach(() => {
      __resetGitAvailableForTest();
    });

    afterEach(() => {
      for (const p of tmps.splice(0)) {
        try {
          fs.rmSync(p, { recursive: true, force: true });
        } catch {
          /* best-effort temp cleanup */
        }
      }
    });

    it('reports the current branch on a normal repo', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      const info = await getGitInfo(root);
      expect(info.kind).toBe('branch');
      expect(info.branch).toBe('main');
      expect(info.unborn).toBeFalsy();
      expect(info.dirty).toBe(false);
    });

    it('reports a dirty working tree with a dirty flag', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\n');
      const info = await getGitInfo(root);
      expect(info.kind).toBe('branch');
      expect(info.dirty).toBe(true);
    });

    it('reports an unborn HEAD (fresh init, zero commits) as a branch', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      const info = await getGitInfo(root);
      expect(info.kind).toBe('branch');
      expect(info.branch).toBe('main');
      expect(info.unborn).toBe(true);
    });

    it('reports a detached HEAD with a 7-char short SHA', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      const sha = git(root, ['rev-parse', 'HEAD']);
      git(root, ['checkout', '--detach', sha]);
      const info = await getGitInfo(root);
      expect(info.kind).toBe('detached');
      expect(info.sha).toBeDefined();
      expect(info.sha?.length).toBe(7);
      expect(sha.startsWith(info.sha ?? '')).toBe(true);
      expect(info.branch).toBeUndefined();
    });

    it('reports a bare repo as kind:bare with no branch/dirty/op', async () => {
      const root = mkTmp();
      execFileSync('git', ['init', '--bare'], { cwd: root, stdio: 'ignore' });
      const info = await getGitInfo(root);
      expect(info.kind).toBe('bare');
      expect(info.branch).toBeUndefined();
      expect(info.sha).toBeUndefined();
      expect(info.dirty).toBeUndefined();
      expect(info.operation).toBeUndefined();
    });

    it('reports a non-git directory as kind:none', async () => {
      const root = mkTmp();
      const info = await getGitInfo(root);
      expect(info.kind).toBe('none');
      expect((await interrogateGit(root)).failure).toBeUndefined();
    });

    it('a rev-parse killed by the timeout is a failure, not "not a repo"', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      vi.mocked(runGitBin).mockResolvedValueOnce({
        ok: false,
        stdout: '',
        stdoutBuffer: Buffer.alloc(0),
        stderr: '',
        code: null,
        notFound: false,
        timedOut: true,
        aborted: false,
        truncated: false,
      });
      expect(await interrogateGit(root)).toEqual({ info: { kind: 'none' }, failure: 'timeout' });
    });

    it('a missing cwd is "not a repo" and does not latch git as missing', async () => {
      const gone = path.join(mkTmp(), 'removed-worktree');
      expect(await interrogateGit(gone)).toEqual({ info: { kind: 'none' } });
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      expect((await interrogateGit(root)).info).toMatchObject({ kind: 'branch', branch: 'main' });
    });

    const neverAnswered = {
      ok: false,
      stdout: '',
      stdoutBuffer: Buffer.alloc(0),
      stderr: '',
      code: null,
      notFound: false,
      timedOut: true,
      aborted: false,
      truncated: false,
    } as const;

    it('a --show-toplevel killed by the timeout is a failure', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      const original = vi.mocked(runGitBin).getMockImplementation();
      vi.mocked(runGitBin).mockImplementation((bin, args, opts) =>
        args.includes('--show-toplevel')
          ? Promise.resolve({ ...neverAnswered })
          : (original as typeof runGitBin)(bin, args, opts),
      );
      try {
        const r = await interrogateGit(root);
        expect(r.failure).toBe('timeout');
        expect(r.info).toEqual({ kind: 'none' });
        expect(r.gitDir).toBeDefined();
      } finally {
        vi.mocked(runGitBin).mockImplementation(original as typeof runGitBin);
      }
    });

    it('a detached --short HEAD killed by the timeout is a failure', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      git(root, ['checkout', '--detach', git(root, ['rev-parse', 'HEAD'])]);
      const original = vi.mocked(runGitBin).getMockImplementation();
      vi.mocked(runGitBin).mockImplementation((bin, args, opts) =>
        args.includes('--short=7')
          ? Promise.resolve({ ...neverAnswered })
          : (original as typeof runGitBin)(bin, args, opts),
      );
      try {
        const r = await interrogateGit(root);
        expect(r.failure).toBe('timeout');
        expect(r.info).toEqual({ kind: 'none' });
      } finally {
        vi.mocked(runGitBin).mockImplementation(original as typeof runGitBin);
      }
    });

    it('detects a linked worktree and labels it by basename', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      git(root, ['branch', 'feature']);
      const wt = path.join(root, '..', `wt-${path.basename(root)}-feat`);
      git(root, ['worktree', 'add', wt, 'feature']);
      tmps.push(wt);
      const info = await getGitInfo(wt);
      expect(info.kind).toBe('branch');
      expect(info.branch).toBe('feature');
      expect(info.isWorktree).toBe(true);
      expect(info.worktreeName).toBe(path.basename(wt));
    });

    it('linked worktree interrogation returns its own gitDir and the main commonDir', async () => {
      // Git stores a linked worktree's paths canonically, so an aliased temp dir (macOS /var →
      // /private/var) would compare an alias against its target; repo identity is lexical by design.
      const root = fs.realpathSync.native(mkTmp());
      gitInit(root, 'main');
      commit(root);
      git(root, ['branch', 'feature']);
      const wt = path.join(root, '..', `wt-${path.basename(root)}-dirs`);
      git(root, ['worktree', 'add', wt, 'feature']);
      tmps.push(wt);
      const r = await interrogateGit(wt);
      expect(r.gitDir?.endsWith(`/.git/worktrees/${path.basename(wt)}`)).toBe(true);
      expect(r.commonDir?.endsWith('/.git')).toBe(true);
      expect(r.gitDir).not.toContain('\\');
      expect(r.commonDir).not.toContain('\\');
      const main = await interrogateGit(root);
      expect(main.gitDir).toBe(main.commonDir);
      expect(main.commonDir).toBe(r.commonDir);
    });

    it('skipDirty omits the dirty status call', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      fs.writeFileSync(path.join(root, 'a.txt'), 'changed\n');
      vi.mocked(runGitBin).mockClear();
      const r = await interrogateGit(root, { skipDirty: true });
      expect(r.info.kind).toBe('branch');
      expect(r.info.dirty).toBeUndefined();
      expect(vi.mocked(runGitBin).mock.calls.some(([, args]) => args[0] === 'status')).toBe(false);
    });

    it('does not flag the main working tree as a worktree', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      const info = await getGitInfo(root);
      expect(info.isWorktree).toBeFalsy();
    });

    it('detects a mid-rebase operation', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root, 'a.txt', 'l1\n', 'c1');
      // Build a conflict so an interactive-less rebase stops mid-operation.
      commit(root, 'a.txt', 'l1\nmain\n', 'c2-main');
      git(root, ['checkout', '-b', 'topic', 'HEAD~1']);
      commit(root, 'a.txt', 'l1\ntopic\n', 'c2-topic');
      let stopped = false;
      try {
        execFileSync('git', ['rebase', 'main'], { cwd: root, stdio: 'ignore' });
      } catch {
        stopped = true; // rebase halted on the conflict — exactly what we want
      }
      expect(stopped).toBe(true);
      const info = await getGitInfo(root);
      expect(info.operation).toBe('rebase');
      // Abort so cleanup doesn't trip over an in-progress rebase.
      try {
        execFileSync('git', ['rebase', '--abort'], { cwd: root, stdio: 'ignore' });
      } catch {
        /* ignore */
      }
    });

    it('resolves to kind:none when interrogation exceeds the timeout', async () => {
      const dir = mkTmp();
      if (process.platform === 'win32') {
        // execFile can't spawn a shell script without a shell on Windows; a 1 ms budget
        // against real git reliably exceeds the spawn+exec time there and is killed.
        gitInit(dir, 'main');
        commit(dir);
        const info = await getGitInfo(dir, { timeoutMs: 1 });
        expect(info.kind).toBe('none');
        return;
      }
      // Unix (incl. CI): a fake git that always outlasts the budget makes the timeout
      // deterministic. A tiny wall-clock budget against real git is a race the fast CI
      // runner can win — returning a branch before the kill timer fires.
      const slowGit = path.join(dir, 'slow-git.sh');
      fs.writeFileSync(slowGit, '#!/bin/sh\nexec sleep 5\n');
      fs.chmodSync(slowGit, 0o755);
      const info = await getGitInfo(dir, { gitBin: slowGit, timeoutMs: 100 });
      expect(info.kind).toBe('none');
    });

    it('caches gitAvailable=false after git is not found (no re-spawn)', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      // Force the "git not found" path via an explicit override, then confirm the
      // process-level cache short-circuits the next call to kind:none.
      const info = await getGitInfo(root, { gitBin: 'definitely-not-a-real-git-binary-xyz' });
      expect(info.kind).toBe('none');
      // Subsequent calls (even with a real git) stay none until reset.
      const info2 = await getGitInfo(root);
      expect(info2.kind).toBe('none');
      __resetGitAvailableForTest();
      const info3 = await getGitInfo(root);
      expect(info3.kind).toBe('branch');
    });
    // Real-git suite: many synchronous git spawns; the 5s default is starved under full-suite
    // import/transform load (passes fast in isolation). Headroom only — no assertion change.
  },
  30_000,
);

d(
  'branch switcher host functions (Slice B, real git on scratch repos)',
  () => {
    beforeEach(() => {
      __resetGitAvailableForTest();
    });
    afterEach(() => {
      for (const p of tmps.splice(0)) {
        try {
          fs.rmSync(p, { recursive: true, force: true });
        } catch {
          /* best-effort */
        }
      }
    });

    it('listBranches enumerates local branches, sorted, with the current marked', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      git(root, ['branch', 'feature']);
      git(root, ['branch', 'aaa-first']);
      const { branches, current } = await listBranches(root);
      expect(branches).toEqual(['aaa-first', 'feature', 'main']);
      expect(current).toBe('main');
    });

    it('listBranches reports current=null when detached', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      const sha = git(root, ['rev-parse', 'HEAD']);
      git(root, ['checkout', '--detach', sha]);
      const { current } = await listBranches(root);
      expect(current).toBeNull();
    });

    it('isDirty reflects a tracked working-tree change', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      expect(await isDirty(root)).toBe(false);
      fs.writeFileSync(path.join(root, 'a.txt'), 'one\nchanged\n');
      expect(await isDirty(root)).toBe(true);
    });

    it('switchBranch checks out a known branch and updates the indicator', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      git(root, ['branch', 'feature']);
      const res = await switchBranch(root, 'feature');
      expect(res.ok).toBe(true);
      const info = await getGitInfo(root);
      expect(info.branch).toBe('feature');
    });

    it('switchBranch returns a typed failure on a non-zero exit', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      const res = await switchBranch(root, 'no-such-branch');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('failed');
        expect(res.message.length).toBeGreaterThan(0);
      }
    });
    it('switchBranch in a removed folder says "folder not found"', async () => {
      const res = await switchBranch(path.join(mkTmp(), 'gone-wt'), 'main');
      expect(res).toEqual({ ok: false, reason: 'failed', message: 'folder not found' });
    });
    // Headroom for the real-git subprocess spawns under full-suite load (see above).
  },
  30_000,
);

describe('ref list parsers (pure)', () => {
  it('parseRefList preserves git --sort order and de-dupes blanks/repeats', () => {
    expect(parseRefList('v2.0.0\nv1.0.0\nv2.0.0\n\n')).toEqual(['v2.0.0', 'v1.0.0']);
  });
  it('parseRemoteList drops the symbolic <remote>/HEAD alias only', () => {
    expect(parseRemoteList('origin/HEAD\norigin/main\nupstream/dev\n')).toEqual([
      'origin/main',
      'upstream/dev',
    ]);
  });
});

d(
  'compare ref enumeration (Compare dialog, real git on scratch repos)',
  () => {
    beforeEach(() => {
      __resetGitAvailableForTest();
    });
    afterEach(() => {
      for (const p of tmps.splice(0)) {
        try {
          fs.rmSync(p, { recursive: true, force: true });
        } catch {
          /* best-effort */
        }
      }
    });

    it('listRefs returns remotes (excluding origin/HEAD) and tags alongside branches', async () => {
      const remoteRepo = mkTmp();
      gitInit(remoteRepo, 'main');
      commit(remoteRepo);

      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      git(root, ['branch', 'feature']);
      git(root, ['remote', 'add', 'origin', remoteRepo]);
      git(root, ['fetch', '-q', 'origin']);
      // A symbolic origin/HEAD is the noise the enumeration must exclude.
      git(root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
      git(root, ['tag', 'v1.0.0']);
      git(root, ['tag', 'v2.0.0']);

      const refs = await listRefs(root);
      expect(refs.branches).toEqual(expect.arrayContaining(['feature', 'main']));
      expect(refs.remotes).toContain('origin/main');
      expect(refs.remotes).not.toContain('origin/HEAD');
      expect(refs.tags).toEqual(expect.arrayContaining(['v1.0.0', 'v2.0.0']));
    });

    it('listRefs yields empty remote/tag lists in a repo without any', async () => {
      const root = mkTmp();
      gitInit(root, 'main');
      commit(root);
      const refs = await listRefs(root);
      expect(refs.remotes).toEqual([]);
      expect(refs.tags).toEqual([]);
    });
  },
  30_000,
);
