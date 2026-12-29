// One bounded, cancellable git runner. Every git spawn in the app routes through here so timeouts,
// output caps, and cancellation are uniform. See docs/specs/archive/2026-07-07-git-host-robustness.md.
import { AsyncLocalStorage } from 'node:async_hooks';
import { type ChildProcess, execFile } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rmdir } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';

import type { GitFailure } from '@conduit/protocol/git';

const gitStarted = channel('conduit.git');

const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

export interface GitResult {
  ok: boolean; // true iff the process exited 0 within all limits and took all of its stdin
  stdout: string; // utf8 decode of stdoutBuffer; '' unless ok
  stdoutBuffer: Buffer; // raw bytes (empty unless ok) — for binary-safe blob reads
  stderr: string; // utf8 stderr (for surfacing git action failure messages)
  code: number | null; // exit code; null when killed by timeout/abort
  signal?: string;
  notFound: boolean; // ENOENT with the cwd present — the binary isn't on PATH
  cwdMissing?: boolean; // ENOENT because the cwd is gone (e.g. a removed worktree), not the binary
  timedOut: boolean; // killed by our timeout
  aborted: boolean; // killed by the caller's AbortSignal
  truncated: boolean; // output exceeded maxBuffer
}

/** undefined when r.ok. */
export function gitFailureOf(r: GitResult): GitFailure | undefined {
  if (r.ok) return undefined;
  if (r.timedOut) return 'timeout';
  if (r.notFound) return 'not-found';
  return 'failed';
}

/** Copy for a failure git printed nothing about, so a gone folder never reads as an exit code. */
export function gitFailureText(r: GitResult, fallback: string): string {
  if (r.cwdMissing) return 'folder not found';
  if (r.notFound) return 'git not found';
  return fallback;
}

export interface GitOpts {
  cwd: string;
  timeoutMs?: number;
  maxBuffer?: number;
  signal?: AbortSignal;
  stdin?: string;
}

const EMPTY = Buffer.alloc(0);

// A child that exits without reading all of its stdin fails our pending write with one of these.
// Its exit code already carries the outcome. See docs/specs/archive/2026-11-14-linux-sigtrap.md (B1).
const EARLY_EXIT_STDIN_CODES = new Set(['EPIPE', 'ERR_STREAM_DESTROYED']);

/** Fold a stdin delivery error into the result: an early exit's EPIPE changes nothing, any other
 *  error means the child never got its input, so its output can't be trusted. */
export function withStdinError(r: GitResult, err: NodeJS.ErrnoException | undefined): GitResult {
  if (!err || EARLY_EXIT_STDIN_CODES.has(err.code ?? '')) return r;
  const note = `stdin: ${err.message}`;
  return {
    ...r,
    ok: false,
    stdout: '',
    stdoutBuffer: EMPTY,
    stderr: r.stderr ? `${r.stderr}\n${note}` : note,
  };
}

// B's served git reads run the shared git code on a repo a peer may have written; the scope pins
// every spawn inside it to the checked dirs and switches off config that runs programs
// (apps/engine/network/remote-operations/git-neutral.ts). A scope, not a parameter, so that code stays unchanged.
type GitEnv = Readonly<Record<string, string>>;
type BeforeGit = () => Promise<GitEnv | null>;
type Prepared = { env: GitEnv; config: string[] };
const scopedEnv = new AsyncLocalStorage<BeforeGit | Prepared | undefined>();
const remote = new AsyncLocalStorage<boolean>();

/** New requests must not inherit a previous command's authorization. Async work
 * started here, including timers, stays remote after the handler returns. */
export function withRemoteGitRequest<T>(run: () => T): T {
  return remote.run(true, () => scopedEnv.run(undefined, run));
}

/** An owner's local window can be notified by a different window's remote request. */
export function withLocalGitRequest<T>(run: () => T): T {
  return remote.run(false, () => scopedEnv.run(undefined, run));
}

/** A provider supplies fresh overrides before each spawn. Returning null refuses that command. */
export function withGitEnv<T>(env: GitEnv | BeforeGit, fn: () => Promise<T>): Promise<T> {
  return scopedEnv.run(typeof env === 'function' ? env : prepare(env), fn);
}

function prepare(env: GitEnv): Prepared {
  // Git before 2.31 ignores GIT_CONFIG_COUNT. Convert scoped overrides only,
  // leaving the caller's own config and the process environment untouched.
  const count = Number(env.GIT_CONFIG_COUNT ?? 0);
  if (!count) return { env, config: [] };
  const clean: Record<string, string> = { ...env, GIT_CONFIG_COUNT: '0' };
  const config: string[] = [];
  for (let i = 0; i < count; i++) {
    const key = env[`GIT_CONFIG_KEY_${i}`];
    const value = env[`GIT_CONFIG_VALUE_${i}`];
    if (!key || key.includes('=') || value === undefined) throw Error('Invalid Git configuration.');
    config.push('-c', `${key}=${value}`);
    delete clean[`GIT_CONFIG_KEY_${i}`];
    delete clean[`GIT_CONFIG_VALUE_${i}`];
  }
  return { env: clean, config };
}

// These are the only probes needed to construct the guard itself. Never run
// a general command under a static environment supplied by the caller.
function probe(args: string[], scope: Prepared | undefined) {
  if (!scope) return false;
  if (args[0] === 'rev-parse' && args.length === 2)
    return [
      '--show-toplevel',
      '--absolute-git-dir',
      '--git-common-dir',
      '--is-inside-work-tree',
    ].includes(args[1]);
  if (args.length === 4 && args.join(' ') === 'check-ignore --no-index -z --stdin') return true;
  if (args[0] !== 'config') return false;
  if (args.length === 6 && args[1] === '--file' && args[2])
    return args.slice(3).join(' ') === '--no-includes --list -z';
  return (
    !!scope.env.GIT_DIR &&
    args.length === 5 &&
    args.join(' ') === 'config --list --includes --show-origin -z'
  );
}

/** Run an arbitrary binary (git by default) with resource limits. Never rejects — the outcome is
 *  entirely in the returned {@link GitResult} flags so callers branch instead of try/catch. */
export async function runGitBin(gitBin: string, args: string[], opts: GitOpts): Promise<GitResult> {
  const scope = scopedEnv.getStore();
  const guarded = remote.getStore();
  if (typeof scope === 'function' || guarded) {
    // The check lists config in its own pinned scope. Only this one spawn gets the fresh overrides.
    try {
      if (!opts.signal?.aborted && (!guarded || gitBin === 'git')) {
        if (typeof scope === 'function') {
          const env = await scope();
          if (env && !opts.signal?.aborted) {
            const checked = prepare(env);
            if (
              !guarded ||
              (env.GIT_DIR &&
                env.GIT_COMMON_DIR &&
                env.GIT_WORK_TREE &&
                checked.config.includes('core.fsmonitor=false') &&
                checked.config.includes('core.hooksPath=/dev/null'))
            )
              return guarded && args[0] === 'ls-remote'
                ? await isolatedRemote(args, opts)
                : spawnGit(gitBin, args, opts, checked);
          }
        } else if (probe(args, scope)) {
          return spawnGit(
            gitBin,
            ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args],
            opts,
            scope,
          );
        }
      }
    } catch {
      // Refuse a failed check just like an explicit denial, without exposing host paths.
    }
    return {
      ok: false,
      stdout: '',
      stdoutBuffer: EMPTY,
      stderr: '',
      code: null,
      notFound: false,
      timedOut: false,
      aborted: !!opts.signal?.aborted,
      truncated: false,
    };
  }
  return spawnGit(gitBin, args, opts, scope);
}

// A pinned repository is safe for discovery, but can still supply transport
// programs. Start the transport with neither that repository nor inherited Git settings.
async function isolatedRemote(args: string[], opts: GitOpts) {
  const url = args[4];
  if (
    args.slice(0, 4).join(' ') !== 'ls-remote --exit-code --refs --' ||
    !url ||
    !/^(https|ssh):\/\//.test(url) ||
    /[\s\p{Cc}\\]/u.test(url)
  )
    throw Error('Invalid Git remote');
  const parsed = new URL(url);
  if (
    !parsed.hostname ||
    parsed.hostname.startsWith('-') ||
    parsed.username.startsWith('-') ||
    parsed.password
  )
    throw Error('Invalid Git remote');
  const parent = await realpath(tmpdir());
  const cwd = await mkdtemp(join(parent, 'conduit-refs-'));
  try {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      GIT_CEILING_DIRECTORIES: parent,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: devNull,
      GIT_CONFIG_PARAMETERS: '',
      GIT_ALLOW_PROTOCOL: 'https:ssh',
      GIT_TERMINAL_PROMPT: '0',
    };
    return await spawnGit('git', args, { ...opts, cwd }, undefined, env);
  } finally {
    await rmdir(cwd);
  }
}

function spawnGit(
  gitBin: string,
  args: string[],
  opts: GitOpts,
  scope?: Prepared,
  inherited: NodeJS.ProcessEnv = process.env,
): Promise<GitResult> {
  return new Promise((resolve) => {
    // Resolve only once stdin has settled too, so a delivery error always reaches the result.
    let stdinSettled: Promise<NodeJS.ErrnoException | undefined> = Promise.resolve(undefined);
    const settle = (r: GitResult) => {
      void stdinSettled.then((err) => resolve(withStdinError(r, err)));
    };
    const finished = (err: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean; signal?: string }) | null;
      const buf = Buffer.isBuffer(stdout) ? stdout : EMPTY;
      const errText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : '';
      if (!e) {
        settle({
          ok: true,
          stdout: buf.toString('utf8'),
          stdoutBuffer: buf,
          stderr: errText,
          code: 0,
          notFound: false,
          timedOut: false,
          aborted: false,
          truncated: false,
        });
        return;
      }
      const aborted = opts.signal?.aborted === true || e.name === 'AbortError';
      // spawn reports a missing cwd as ENOENT too; reading that as "no git" latches every later
      // interrogation off (multi-repo-tracking engine review r2).
      const enoent = e.code === 'ENOENT';
      const cwdMissing = enoent && !!opts.cwd && !existsSync(opts.cwd);
      const notFound = enoent && !cwdMissing;
      const truncated =
        e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || /maxBuffer/i.test(e.message ?? '');
      // execFile's own timeout kills with SIGTERM and sets `killed`; distinguish it from an abort.
      const timedOut = !aborted && e.killed === true && (opts.timeoutMs ?? 0) > 0;
      settle({
        ok: false,
        stdout: '',
        stdoutBuffer: EMPTY,
        stderr: errText,
        code: typeof e.code === 'number' ? e.code : null,
        ...(e.signal && { signal: e.signal }),
        notFound,
        ...(cwdMissing ? { cwdMissing } : {}),
        timedOut,
        aborted,
        truncated,
      });
    };
    let child: ChildProcess;
    try {
      child = execFile(
        gitBin,
        scope?.config.length ? [...scope.config, ...args] : args,
        {
          cwd: opts.cwd,
          // Without this, `git status` refreshes the index's stat cache and rewrites `.git/index`;
          // the project watcher sees that, re-runs `git status`, and an idle repo loops on its own
          // `fsChanged` (~3/s). Mutating commands take their required locks regardless.
          env: {
            ...inherited,
            ...scope?.env,
            GIT_OPTIONAL_LOCKS: '0',
            // Keep inherited command settings, but never discover a bare repository by walking up.
            GIT_CONFIG_PARAMETERS: [
              scope?.env.GIT_CONFIG_PARAMETERS ?? inherited.GIT_CONFIG_PARAMETERS,
              "'safe.bareRepository=explicit'",
            ]
              .filter(Boolean)
              .join(' '),
          },
          windowsHide: true,
          maxBuffer: opts.maxBuffer ?? DEFAULT_MAX_BUFFER,
          timeout: opts.timeoutMs ?? 0, // 0 → execFile imposes no timeout
          encoding: 'buffer',
          signal: opts.signal,
        },
        finished,
      );
    } catch (error) {
      // Such as a command line that is too long. Nobody who runs git expects this to throw.
      finished(error instanceof Error ? error : new Error(String(error)), EMPTY, EMPTY);
      return;
    }
    if (gitStarted.hasSubscribers) {
      const command =
        args[0] === 'status' && args.includes('--untracked-files=all')
          ? args.includes('--porcelain') && args.includes('-z')
            ? 'status'
            : 'otherStatus'
          : args[0] === 'diff' && args.includes('--numstat')
            ? 'numstat'
            : args[0] === 'ls-files' && args.includes('-t')
              ? 'listing'
              : 'other';
      const folder = opts.cwd;
      gitStarted.publish({ folder, command, open: true });
      child.once('close', () => gitStarted.publish({ folder, command, open: false }));
    }
    const stdin = child.stdin;
    if (opts.stdin != null && stdin) {
      // Without an 'error' listener, the EPIPE from a child that exits early is an uncaught
      // exception in main. See docs/specs/archive/2026-11-14-linux-sigtrap.md (B1).
      stdinSettled = new Promise((done) => {
        stdin.on('error', (err: NodeJS.ErrnoException) => done(err));
        stdin.on('close', () => done(undefined));
      });
      stdin.end(opts.stdin);
    }
  });
}

/** Run git with an arg array (never a shell string). */
export function runGit(args: string[], opts: GitOpts): Promise<GitResult> {
  return runGitBin('git', args, opts);
}

/** Map `fn` over `items` with at most `limit` in flight, preserving input order in the result. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
