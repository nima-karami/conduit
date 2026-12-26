import { describe, expect, it, vi } from 'vitest';
import { type GitResult, runGitBin } from '../../../../packages/git/git-exec';
import {
  listRefs,
  parseBranchList,
  parseLocalAndRemoteRefs,
} from '../../../../packages/workspace/source-control/git-info';
import { decideSwitch, isKnownRef } from './git-switch';

vi.mock('../../../../packages/git/git-exec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../packages/git/git-exec')>();
  return { ...actual, runGitBin: vi.fn(actual.runGitBin) };
});

/**
 * The branch switcher gates use the host's own ref list so a renderer string cannot reach
 * `execFile` as an unchecked branch name.
 */

describe('decideSwitch', () => {
  it('refuses when busy', () => {
    expect(decideSwitch({ busy: true, dirty: false })).toEqual({ ok: false, reason: 'busy' });
  });

  it('allows when idle and clean', () => {
    expect(decideSwitch({ busy: false, dirty: false })).toEqual({ ok: true });
  });

  it('refuses when idle but dirty', () => {
    expect(decideSwitch({ busy: false, dirty: true })).toEqual({ ok: false, reason: 'dirty' });
  });

  it('busy takes precedence over dirty (busy is the more dangerous condition)', () => {
    expect(decideSwitch({ busy: true, dirty: true })).toEqual({ ok: false, reason: 'busy' });
  });
});

describe('isKnownRef', () => {
  it('accepts a ref in the host-enumerated set', () => {
    expect(isKnownRef('feature', ['main', 'feature'])).toBe(true);
  });

  it('rejects a ref not in the set (no smuggled arg)', () => {
    expect(isKnownRef('--upload-pack=evil', ['main', 'feature'])).toBe(false);
    expect(isKnownRef('nope', ['main', 'feature'])).toBe(false);
  });

  it('rejects everything against an empty list', () => {
    expect(isKnownRef('main', [])).toBe(false);
  });

  it('rejects the empty string', () => {
    expect(isKnownRef('', ['main'])).toBe(false);
  });
});

describe('parseBranchList', () => {
  it('parses, de-dupes blanks, and locale-sorts for-each-ref output', () => {
    const stdout = 'main\nfeature\n\n  bugfix  \nfeature\n';
    expect(parseBranchList(stdout)).toEqual(['bugfix', 'feature', 'main']);
  });

  it('returns an empty list for empty output', () => {
    expect(parseBranchList('')).toEqual([]);
  });
});

describe('listRefs', () => {
  it('reports a failed subprocess even when its output is empty', async () => {
    const refs = await listRefs(process.cwd(), { gitBin: process.execPath });
    expect(refs.error).toBe('failed');
  });

  function gitResult(overrides: Partial<GitResult> = {}): GitResult {
    return {
      ok: true,
      stdout: '',
      stdoutBuffer: Buffer.alloc(0),
      stderr: '',
      code: 0,
      notFound: false,
      timedOut: false,
      aborted: false,
      truncated: false,
      ...overrides,
    };
  }

  it.each(['refs/heads', 'refs/tags'])('recovers one timeout reading %s', async (namespace) => {
    let stillNeedsFirstAttempt = true;
    const run = vi.fn(async (_gitBin: string, args: string[]) => {
      if (stillNeedsFirstAttempt && args.includes(namespace)) {
        stillNeedsFirstAttempt = false;
        return gitResult({ ok: false, code: null, timedOut: true });
      }
      return gitResult({
        stdout: args.includes('refs/heads') ? '*\trefs/heads/main\tmain\n' : 'v1\n',
      });
    });
    await vi.mocked(runGitBin).withImplementation(run, async () => {
      expect(await listRefs('/repo')).toEqual({
        branches: ['main'],
        current: 'main',
        remotes: [],
        tags: ['v1'],
      });
      expect(run.mock.calls.filter(([, args]) => args.includes(namespace))).toHaveLength(2);
      expect(run).toHaveBeenCalledTimes(3);
    });
  });

  it.each([
    { timedOut: true, error: 'timeout', branchReads: 2 },
    { timedOut: false, error: 'failed', branchReads: 1 },
  ])(
    'returns $error after $branchReads branch read(s)',
    async ({ timedOut, error, branchReads }) => {
      const run = vi.fn(async (_gitBin: string, args: string[]) =>
        args.includes('refs/heads')
          ? gitResult({ ok: false, code: timedOut ? null : 128, timedOut })
          : gitResult(),
      );
      await vi.mocked(runGitBin).withImplementation(run, async () => {
        expect((await listRefs('/repo')).error).toBe(error);
        expect(run.mock.calls.filter(([, args]) => args.includes('refs/heads'))).toHaveLength(
          branchReads,
        );
        expect(run).toHaveBeenCalledTimes(branchReads + 1);
      });
    },
  );

  it('falls back to separate bounded reads when the combined list exceeds the output limit', async () => {
    const run = vi.fn(async (_gitBin: string, args: string[]) => {
      const heads = args.includes('refs/heads');
      const remotes = args.includes('refs/remotes');
      if (heads && remotes) return gitResult({ ok: false, code: null, truncated: true });
      if (args[0] === 'symbolic-ref' || heads) return gitResult({ stdout: 'main\n' });
      if (remotes) {
        expect(args).toContain('--count=500');
        return gitResult({
          stdout: ' \trefs/remotes/origin/HEAD\torigin\n \trefs/remotes/origin/main\torigin/main\n',
        });
      }
      return gitResult({ stdout: 'v1\n' });
    });
    await vi.mocked(runGitBin).withImplementation(run, async () => {
      expect(await listRefs('/repo')).toEqual({
        branches: ['main'],
        current: 'main',
        remotes: ['origin/main'],
        tags: ['v1'],
      });
      expect(run).toHaveBeenCalledTimes(5);
    });
  });
});

describe('parseLocalAndRemoteRefs', () => {
  it('uses the namespace to distinguish a local branch from a similarly named remote ref', () => {
    const result = parseLocalAndRemoteRefs(
      [
        '*\trefs/heads/main\tmain',
        ' \trefs/heads/origin/dev\theads/origin/dev',
        ' \trefs/remotes/origin/HEAD\torigin',
        ' \trefs/remotes/origin/dev\tremotes/origin/dev',
      ].join('\r\n'),
    );
    expect(result).toEqual({
      branches: ['heads/origin/dev', 'main'],
      current: 'main',
      remotes: ['remotes/origin/dev'],
    });
  });

  it('returns no current branch when HEAD is detached and no remotes when none exist', () => {
    expect(parseLocalAndRemoteRefs(' \trefs/heads/main\tmain\n')).toEqual({
      branches: ['main'],
      current: null,
      remotes: [],
    });
  });

  it('caps remote results before omitting symbolic HEAD aliases', () => {
    const rows = Array.from({ length: 500 }, (_, i) => {
      const ref = `origin/topic-${i}`;
      return ` \trefs/remotes/${ref}\t${ref}`;
    });
    rows.unshift(' \trefs/remotes/origin/HEAD\torigin');
    const { remotes } = parseLocalAndRemoteRefs(rows.join('\n'));
    expect(remotes).toHaveLength(499);
    expect(remotes.at(-1)).toBe('origin/topic-498');
  });
});
