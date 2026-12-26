import { describe, expect, it } from 'vitest';
import '../../helpers/clean-git-env';
import { GIT_TIMEOUT } from '@conduit/protocol/git';
import {
  type GitResult,
  gitFailureOf,
  gitFailureText,
  mapWithConcurrency,
  runGitBin,
  withStdinError,
} from '../../../packages/git/git-exec';

// Use node itself as a deterministic fake "git" binary so these tests need no real git and can
// script hangs, oversize output, and exit codes precisely.
const node = process.execPath;
const cwd = process.cwd();

describe('runGitBin (node as a fake binary)', () => {
  it('returns ok + stdout on a clean exit', async () => {
    const r = await runGitBin(node, ['-e', 'process.stdout.write("hello")'], { cwd });
    expect(r.ok).toBe(true);
    expect(r.stdout).toBe('hello');
    expect(r.code).toBe(0);
    expect(r.timedOut).toBe(false);
  });

  it('runs every git with optional locks off, keeping the rest of the environment', async () => {
    const r = await runGitBin(
      node,
      [
        '-e',
        'process.stdout.write(JSON.stringify([process.env.GIT_OPTIONAL_LOCKS, !!process.env.PATH]))',
      ],
      { cwd },
    );
    expect(JSON.parse(r.stdout)).toEqual(['0', true]);
  });

  it('flags a nonzero exit without throwing', async () => {
    const r = await runGitBin(node, ['-e', 'process.exit(3)'], { cwd });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(3);
    expect(r.notFound).toBe(false);
  });

  it('times out and flags timedOut on a hang', async () => {
    const r = await runGitBin(node, ['-e', 'setTimeout(()=>{}, 60000)'], { cwd, timeoutMs: 300 });
    expect(r.ok).toBe(false);
    expect(r.timedOut).toBe(true);
    expect(r.aborted).toBe(false);
  });

  it('aborts and flags aborted when the signal fires', async () => {
    const ac = new AbortController();
    const p = runGitBin(node, ['-e', 'setTimeout(()=>{}, 60000)'], { cwd, signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.aborted).toBe(true);
  });

  it('flags truncated when output exceeds maxBuffer', async () => {
    const r = await runGitBin(node, ['-e', 'process.stdout.write("x".repeat(5000))'], {
      cwd,
      maxBuffer: 1000,
    });
    expect(r.ok).toBe(false);
    expect(r.truncated).toBe(true);
  });

  it('captures stderr on a failing exit', async () => {
    const r = await runGitBin(node, ['-e', 'process.stderr.write("boom");process.exit(1)'], {
      cwd,
    });
    expect(r.ok).toBe(false);
    expect(r.stderr).toBe('boom');
  });

  it('flags notFound for a missing binary', async () => {
    const r = await runGitBin('definitely-not-a-real-binary-xyz', ['--version'], { cwd });
    expect(r.notFound).toBe(true);
    expect(r.cwdMissing).toBeUndefined();
  });

  it('a missing cwd is cwdMissing, not a missing binary', async () => {
    const r = await runGitBin(node, ['-e', '0'], { cwd: `${cwd}/no-such-dir-xyz` });
    expect(r.ok).toBe(false);
    expect(r.notFound).toBe(false);
    expect(r.cwdMissing).toBe(true);
  });

  it('an empty cwd never reads as a missing folder', async () => {
    const r = await runGitBin('definitely-not-a-real-binary-xyz', ['--version'], { cwd: '' });
    expect(r.notFound).toBe(true);
    expect(r.cwdMissing).toBeUndefined();
  });

  it('feeds stdin when provided', async () => {
    const script =
      'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>process.stdout.write(d.toUpperCase()))';
    const r = await runGitBin(node, ['-e', script], { cwd, stdin: 'abc' });
    expect(r.stdout).toBe('ABC');
  });

  // Larger than any pipe buffer, so the write is still pending when the child exits.
  const bigStdin = 'x'.repeat(4 * 1024 * 1024);

  it('a child that exits before reading stdin returns its exit code, no uncaught EPIPE', async () => {
    const r = await runGitBin(node, ['-e', 'process.exit(7)'], { cwd, stdin: bigStdin });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(7);
    expect(r.stderr).toBe('');
  });

  it('an early clean exit with unread stdin is still ok', async () => {
    const r = await runGitBin(node, ['-e', 'process.stdout.write("done");process.exit(0)'], {
      cwd,
      stdin: bigStdin,
    });
    expect(r.ok).toBe(true);
    expect(r.stdout).toBe('done');
  });

  it('any stdin error other than an early exit fails the result and says why', () => {
    const okResult: GitResult = {
      ok: true,
      stdout: 'partial',
      stdoutBuffer: Buffer.from('partial'),
      stderr: '',
      code: 0,
      notFound: false,
      timedOut: false,
      aborted: false,
      truncated: false,
    };
    const err = (code: string, message: string) => Object.assign(new Error(message), { code });
    expect(withStdinError(okResult, undefined)).toBe(okResult);
    expect(withStdinError(okResult, err('EPIPE', 'write EPIPE'))).toBe(okResult);
    expect(withStdinError(okResult, err('ERR_STREAM_DESTROYED', 'destroyed'))).toBe(okResult);
    const r = withStdinError(okResult, err('EIO', 'write EIO'));
    expect(r).toMatchObject({ ok: false, stdout: '', stderr: 'stdin: write EIO' });
    expect(r.stdoutBuffer.length).toBe(0);
    expect(gitFailureOf(r)).toBe('failed');
  });

  it('a missing binary with stdin still resolves notFound', async () => {
    const r = await runGitBin('definitely-not-a-binary-xyz', [], { cwd, stdin: bigStdin });
    expect(r.ok).toBe(false);
    expect(r.notFound).toBe(true);
  });

  it('exposes ordered timeout tiers', () => {
    expect(GIT_TIMEOUT.metadata).toBeLessThan(GIT_TIMEOUT.diff);
  });
});

describe('mapWithConcurrency', () => {
  it('preserves order and caps in-flight count', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const fn = async (n: number) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return n * 2;
    };
    const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, fn);
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(maxInFlight).toBeLessThanOrEqual(2);
  });

  it('returns [] for an empty list', async () => {
    expect(await mapWithConcurrency([], 4, async (x) => x)).toEqual([]);
  });
});

describe('gitFailureOf', () => {
  const result = (over: Partial<GitResult>): GitResult => ({
    ok: false,
    stdout: '',
    stdoutBuffer: Buffer.alloc(0),
    stderr: '',
    code: 1,
    notFound: false,
    timedOut: false,
    aborted: false,
    truncated: false,
    ...over,
  });

  it('maps timedOut, notFound and any other failure; ok has none', () => {
    expect(gitFailureOf(result({ timedOut: true, code: null }))).toBe('timeout');
    expect(gitFailureOf(result({ notFound: true, code: null }))).toBe('not-found');
    expect(gitFailureOf(result({}))).toBe('failed');
    expect(gitFailureOf(result({ truncated: true }))).toBe('failed');
    expect(gitFailureOf(result({ ok: true, code: 0 }))).toBeUndefined();
  });
});

describe('gitFailureText', () => {
  const result = (over: Partial<GitResult>): GitResult => ({
    ok: false,
    stdout: '',
    stdoutBuffer: Buffer.alloc(0),
    stderr: '',
    code: null,
    notFound: false,
    timedOut: false,
    aborted: false,
    truncated: false,
    ...over,
  });

  it('names a missing folder or binary, else the caller fallback', () => {
    expect(gitFailureText(result({ cwdMissing: true }), 'fallback')).toBe('folder not found');
    expect(gitFailureText(result({ notFound: true }), 'fallback')).toBe('git not found');
    expect(gitFailureText(result({ code: 1 }), 'fallback')).toBe('fallback');
  });
});
