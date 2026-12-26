import * as fs from 'node:fs';
import * as path from 'node:path';
import { gitFailureOf, gitFailureText, runGitBin } from '@conduit/git/git-exec';
import { GIT_REF_READ_ATTEMPTS, GIT_TIMEOUT, type GitFailure } from '@conduit/protocol/git';
import { readRegularSync } from '../files/open-regular';
import { gitDirectory } from '../network/fs-deny';
import type { GitInfo, GitOperation } from '../types';

/**
 * Host-side git interrogation (Slice A of the branch/worktree indicator). `getGitInfo`
 * derives a `GitInfo` for a cwd by spawning `git` with an ARG ARRAY (never a shell
 * string — the cwd can't inject), following the `git-actions.ts` precedent. Values come
 * from `git rev-parse`; an in-progress operation is detected by cheap `fs.access` on the
 * gitdir marker files (no extra spawn); dirty is the one optionally-slow `git status`
 * call and is dropped first under time pressure.
 *
 * Every interrogation is bounded by a hard timeout; on timeout/error it resolves to
 * `{ kind: 'none' }` and logs host-side — it NEVER throws into the broadcast. After the
 * first "git not found" the module caches `gitAvailable = false` for the process so a
 * git-less machine never re-spawns.
 *
 * The renderer never imports this (it pulls node:child_process/fs) — `GitInfo` reaches the
 * renderer only via the `state` broadcast.
 */

const DEFAULT_TIMEOUT_MS = 1500;
const MAX_BUFFER = 1024 * 1024;

const slash = (p: string): string => p.replace(/\\/g, '/');

/** Process-level latch: once git is confirmed missing, stop trying to spawn it. */
let gitAvailable = true;

/** Test-only: reset the process-level gitAvailable latch between cases. */
export function __resetGitAvailableForTest(): void {
  gitAvailable = true;
}

interface GitInfoOptions {
  submodules?: boolean;
  /** Hard per-interrogation timeout. Defaults to 1500 ms. */
  timeoutMs?: number;
  /** Override the git binary (tests use this to force the not-found path). */
  gitBin?: string;
  /** Host log sink for swallowed errors (defaults to console.error). */
  log?: (msg: string) => void;
  /** The repo tracker derives dirty from its own status run; see
   *  docs/plans/2026-10-16-multi-repo-tracking.plan.md (Contracts, git-info). */
  skipDirty?: boolean;
}

type RunResult =
  | { ok: true; stdout: string }
  | { ok: false; notFound: boolean; failure?: GitFailure };

/** Run git with an arg array, bounded by a deadline. Never rejects. */
function runGit(
  gitBin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<RunResult> {
  return runGitBin(gitBin, args, { cwd, timeoutMs, maxBuffer: MAX_BUFFER }).then((r) => {
    if (r.ok) return { ok: true, stdout: r.stdout };
    // An exit code is git's own answer ("not a git repository", in any locale); none means it
    // never answered (killed by the timeout, or never spawned). A vanished cwd is a plain "not a
    // repo": the rescan drops it, so there is no last-good answer worth keeping.
    const failure = r.code === null && !r.cwdMissing ? (gitFailureOf(r) ?? 'failed') : undefined;
    return { ok: false, notFound: r.notFound, ...(failure ? { failure } : {}) };
  });
}

/** Map a gitdir marker file/dir to the operation it signals. First match wins. */
const OPERATION_MARKERS: ReadonlyArray<readonly [string, GitOperation]> = [
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['BISECT_LOG', 'bisect'],
];

async function detectOperation(gitDir: string): Promise<GitOperation | undefined> {
  for (const [marker, op] of OPERATION_MARKERS) {
    try {
      await fs.promises.access(path.join(gitDir, marker));
      return op;
    } catch {
      /* marker absent — try the next */
    }
  }
  return undefined;
}

/** One line with the name of a branch. */
const HEAD_MAX_BYTES = 64 * 1024;

/**
 * Read the unborn branch name from `<gitDir>/HEAD`'s `ref: refs/heads/<name>` symref.
 * This is the ONE place we hand-read HEAD — `rev-parse` can't resolve an unborn HEAD
 * (it points at a branch ref that doesn't exist yet). Returns undefined if unreadable.
 */
function readUnbornBranch(gitDir: string): string | undefined {
  try {
    const head = readRegularSync(path.join(gitDir, 'HEAD'), HEAD_MAX_BYTES);
    if (typeof head === 'number') return undefined;
    const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head.toString('utf8').trim());
    return m ? m[1] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Construct a GitInfo from raw facts, enforcing the §3 type-level invariants centrally
 * so the host never emits a shape the renderer's narrowing can't trust.
 */
function makeGitInfo(facts: {
  kind: GitInfo['kind'];
  branch?: string;
  unborn?: boolean;
  sha?: string;
  isWorktree?: boolean;
  worktreeName?: string;
  dirty?: boolean;
  operation?: GitOperation;
}): GitInfo {
  if (facts.kind === 'bare') {
    // Bare repos have no working tree: drop branch/sha/dirty/operation entirely.
    return { kind: 'bare' };
  }
  if (facts.kind === 'none') return { kind: 'none' };

  const info: GitInfo = { kind: facts.kind };
  if (facts.kind === 'branch') {
    info.branch = facts.branch ?? 'HEAD';
    if (facts.unborn) info.unborn = true;
  }
  if (facts.kind === 'detached') {
    info.sha = facts.sha ?? '';
  }
  if (facts.isWorktree && facts.worktreeName) {
    info.isWorktree = true;
    info.worktreeName = facts.worktreeName;
  }
  if (facts.dirty !== undefined) info.dirty = facts.dirty;
  if (facts.operation) info.operation = facts.operation;
  return info;
}

export interface GitInterrogation {
  info: GitInfo;
  /** Absolute, forward-slashed. Present when rev-parse answered. */
  gitDir?: string;
  commonDir?: string;
  /** Git never answered (timeout, spawn failure), so `info` says nothing about the repo and a
   *  caller holding an earlier answer keeps it (multi-repo-tracking spec §3 Errors). Absent for
   *  a real "not a repo". */
  failure?: GitFailure;
}

/**
 * Derive the GitInfo for a cwd. Bounded, non-throwing; `{ kind: 'none' }` on any
 * not-a-repo / timeout / error path.
 */
export async function getGitInfo(cwd: string, opts: GitInfoOptions = {}): Promise<GitInfo> {
  return (await interrogateGit(cwd, opts)).info;
}

/** Like `getGitInfo` but also returns the git dirs from the same `rev-parse`, and whether git
 *  failed to answer at all. */
export async function interrogateGit(
  cwd: string,
  opts: GitInfoOptions = {},
): Promise<GitInterrogation> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  const log = opts.log ?? ((m: string) => console.error(m));

  if (!gitAvailable) return { info: { kind: 'none' }, failure: 'not-found' };
  if (!cwd) return { info: { kind: 'none' } };

  // Bare-ness + the gitdirs first. `--show-toplevel` errors in a bare repo, so it can't
  // ride this call; bare is resolved here before we ever ask for a work-tree top-level.
  const base = await runGit(
    gitBin,
    ['rev-parse', '--is-bare-repository', '--git-dir', '--git-common-dir'],
    cwd,
    timeoutMs,
  );

  if (!base.ok) {
    if (base.notFound) {
      gitAvailable = false;
      log('[git-info] git not found on PATH — disabling git interrogation for this process');
    }
    // With implicit bare discovery disabled, report the badge from disk alone.
    if (!base.failure && !base.notFound) {
      try {
        if (gitDirectory(cwd)) return { info: makeGitInfo({ kind: 'bare' }) };
      } catch {
        // A folder that disappeared or is unreadable has no badge.
      }
    }
    // A non-zero exit means "not a git repo": none, no log spam.
    return { info: { kind: 'none' }, ...(base.failure ? { failure: base.failure } : {}) };
  }

  const baseLines = base.stdout.split('\n').map((l) => l.trim());
  const [isBare, gitDirRaw, gitCommonRaw] = baseLines;

  // Resolve the gitdir to an absolute path (rev-parse may return it relative to cwd).
  const gitDir = gitDirRaw ? path.resolve(cwd, gitDirRaw) : '';
  const gitCommon = gitCommonRaw ? path.resolve(cwd, gitCommonRaw) : '';
  const dirs = {
    ...(gitDir ? { gitDir: slash(gitDir) } : {}),
    ...(gitCommon ? { commonDir: slash(gitCommon) } : {}),
  };

  if (isBare === 'true') return { info: makeGitInfo({ kind: 'bare' }), ...dirs };

  // Work-tree top-level (for the worktree label) — safe now that bare is ruled out.
  const top = await runGit(gitBin, ['rev-parse', '--show-toplevel'], cwd, timeoutMs);
  if (!top.ok && top.failure) return { info: { kind: 'none' }, failure: top.failure, ...dirs };
  const topLevel = top.ok ? top.stdout.trim() : '';

  // Linked worktree: its private git-dir differs from the shared common dir.
  const isWorktree = !!gitDir && !!gitCommon && path.resolve(gitDir) !== path.resolve(gitCommon);
  const worktreeName = isWorktree && topLevel ? path.basename(topLevel) : undefined;

  const operation = gitDir ? await detectOperation(gitDir) : undefined;

  // Branch vs detached: --abbrev-ref returns "HEAD" when detached.
  const abbrev = await runGit(gitBin, ['rev-parse', '--abbrev-ref', 'HEAD'], cwd, timeoutMs);

  let kind: GitInfo['kind'];
  let branch: string | undefined;
  let unborn = false;
  let sha: string | undefined;

  if (!abbrev.ok && abbrev.failure)
    return { info: { kind: 'none' }, failure: abbrev.failure, ...dirs };
  if (!abbrev.ok) {
    // rev-parse HEAD fails on an unborn HEAD (fresh init, zero commits). Distinguish it
    // from a real error by reading the symref name out of HEAD directly.
    const unbornName = gitDir ? readUnbornBranch(gitDir) : undefined;
    if (unbornName) {
      kind = 'branch';
      branch = unbornName;
      unborn = true;
    } else {
      log(`[git-info] HEAD unresolved and no unborn symref for ${cwd}`);
      return { info: { kind: 'none' }, ...dirs };
    }
  } else {
    const name = abbrev.stdout.trim();
    if (name === 'HEAD') {
      const short = await runGit(gitBin, ['rev-parse', '--short=7', 'HEAD'], cwd, timeoutMs);
      if (!short.ok && short.failure)
        return { info: { kind: 'none' }, failure: short.failure, ...dirs };
      kind = 'detached';
      sha = short.ok ? short.stdout.trim().slice(0, 7) : '';
    } else {
      kind = 'branch';
      branch = name;
    }
  }

  // Dirty is the single optionally-slow call and the first thing dropped under the
  // timeout. An unborn HEAD has no index baseline; skip it (dot hidden) to stay cheap.
  let dirty: boolean | undefined;
  if (!unborn && !opts.skipDirty) {
    const status = await runGit(
      gitBin,
      [
        'status',
        ...(opts.submodules === false ? ['--ignore-submodules=all'] : []),
        '--porcelain',
        '--untracked-files=no',
        '-z',
      ],
      cwd,
      timeoutMs,
    );
    if (status.ok) {
      dirty = status.stdout.length > 0;
    }
  }

  return {
    info: makeGitInfo({
      kind,
      branch,
      unborn,
      sha,
      isWorktree,
      worktreeName,
      dirty,
      operation,
    }),
    ...dirs,
  };
}

/**
 * Parse `git for-each-ref --format=%(refname:short) refs/heads` stdout into a
 * locale-sorted branch list. Pure (no IO) so it's unit-testable on canned output. The
 * caller pins the current branch first; this only de-dupes blanks and sorts.
 */
export function parseBranchList(stdout: string): string[] {
  const names = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** The dropdown source AND the host's authoritative allow-list for a switch (Slice B). */
export interface BranchList {
  branches: string[];
  current: string | null;
  error?: GitFailure;
}

/**
 * Enumerate local branches for a cwd (Slice B switcher). Bounded + non-throwing, sharing
 * git-info's discipline (arg array, timeout, `gitAvailable` latch). `current` is the
 * checked-out branch via `symbolic-ref --short HEAD`; it is `null` when detached/unborn
 * (no symbolic HEAD) — the current branch is still pinned first by the caller when set.
 */
export async function listBranches(cwd: string, opts: GitInfoOptions = {}): Promise<BranchList> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  if (!gitAvailable || !cwd) {
    return { branches: [], current: null, error: gitAvailable ? 'failed' : 'not-found' };
  }

  const [refs, head] = await Promise.all([
    forEachRef(gitBin, ['refs/heads'], cwd, timeoutMs),
    runGitBin(gitBin, ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      cwd,
      timeoutMs,
      maxBuffer: MAX_BUFFER,
    }),
  ]);
  if (head.notFound) gitAvailable = false;
  // A detached HEAD is the one unsuccessful symbolic-ref exit that still describes a repo.
  const error = gitFailureOf(refs) ?? (head.code === 1 ? undefined : gitFailureOf(head));
  return {
    branches: parseBranchList(refs.stdout),
    current: head.ok ? head.stdout.trim() || null : null,
    ...(error && { error }),
  };
}

/** Enumerated refs for the Compare dialog (spec 2026-06-30-review-compare-dialog §3): local
 *  branches + remote-tracking branches + tags. This is the OFFERED set only — the host validates
 *  the SPECIFIC picked ref by exact existence (apps/desktop/main/main.ts), decoupled from these caps. */
export interface RefList extends BranchList {
  remotes: string[];
  tags: string[];
}

/** Defensive caps so a repo with thousands of refs can't flood the `git:refsResult` payload
 *  (spec §5; D-E). The lists are display-only; validation is exact and uncapped. */
const REMOTE_CAP = 500;
const TAG_CAP = 500;
const COMBINED_BRANCH_FORMAT = '%(HEAD)%09%(refname)%09%(refname:short)';

/** Split `for-each-ref %(refname:short)` stdout into a de-duped, order-preserving ref list.
 *  Unlike {@link parseBranchList} it does NOT sort — callers (tags) rely on git's `--sort`. */
export function parseRefList(stdout: string): string[] {
  const names = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  return [...new Set(names)];
}

export function parseLocalAndRemoteRefs(stdout: string): BranchList & { remotes: string[] } {
  const branches: string[] = [];
  const remotes: string[] = [];
  let current: string | null = null;
  let remoteCount = 0;
  for (const line of stdout.split('\n')) {
    const [head, full, short] = line.trimEnd().split('\t');
    if (!short) continue;
    if (full.startsWith('refs/heads/')) {
      branches.push(short);
      if (head === '*') current = short;
    } else if (full.startsWith('refs/remotes/') && remoteCount < REMOTE_CAP) {
      remoteCount += 1;
      // Git can shorten a remote's symbolic HEAD to the remote name alone.
      if (!full.endsWith('/HEAD')) remotes.push(short);
    }
  }
  return {
    branches: parseBranchList(branches.join('\n')),
    remotes: [...new Set(remotes)],
    current,
  };
}

async function forEachRef(
  gitBin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  { format = '%(refname:short)', retryTimeout = false } = {},
) {
  const read = () =>
    runGitBin(gitBin, ['for-each-ref', `--format=${format}`, ...args], {
      cwd,
      timeoutMs,
      maxBuffer: MAX_BUFFER,
    });
  const attempts = retryTimeout ? GIT_REF_READ_ATTEMPTS : 1;
  let res = await read();
  for (let attempt = 1; res.timedOut && attempt < attempts; attempt++) res = await read();
  if (res.notFound) gitAvailable = false;
  return res;
}

async function listLocalAndRemoteRefs(cwd: string, gitBin: string, timeoutMs: number) {
  const combined = await forEachRef(
    gitBin,
    ['--sort=refname', 'refs/heads', 'refs/remotes'],
    cwd,
    timeoutMs,
    { format: COMBINED_BRANCH_FORMAT, retryTimeout: true },
  );
  if (!combined.truncated) {
    const error = gitFailureOf(combined);
    return { ...parseLocalAndRemoteRefs(combined.stdout), ...(error && { error }) };
  }

  // Keep the output bound when a repository has too many remote refs to enumerate in one read.
  const [local, remotes] = await Promise.all([
    listBranches(cwd, { gitBin, timeoutMs }),
    forEachRef(
      gitBin,
      [`--count=${REMOTE_CAP}`, '--sort=refname', 'refs/remotes'],
      cwd,
      timeoutMs,
      {
        format: COMBINED_BRANCH_FORMAT,
      },
    ),
  ]);
  const error = local.error ?? gitFailureOf(remotes);
  return {
    ...local,
    remotes: parseLocalAndRemoteRefs(remotes.stdout).remotes,
    ...(error && { error }),
  };
}

/** All ref kinds the Compare dialog offers, in one bounded enumeration. */
export async function listRefs(cwd: string, opts: GitInfoOptions = {}): Promise<RefList> {
  // Compare waits for history and refs together. Give interactive enumeration the same budget.
  const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT.history;
  const gitBin = opts.gitBin ?? 'git';
  if (!gitAvailable || !cwd) {
    return {
      branches: [],
      current: null,
      remotes: [],
      tags: [],
      error: gitAvailable ? 'failed' : 'not-found',
    };
  }
  const [branches, tags] = await Promise.all([
    listLocalAndRemoteRefs(cwd, gitBin, timeoutMs),
    forEachRef(gitBin, [`--count=${TAG_CAP}`, '--sort=-creatordate', 'refs/tags'], cwd, timeoutMs, {
      retryTimeout: true,
    }),
  ]);
  const error = branches.error ?? gitFailureOf(tags);
  return {
    ...branches,
    tags: parseRefList(tags.stdout),
    ...(error && { error }),
  };
}

/**
 * True when the working tree has any tracked change (porcelain non-empty). Mirrors the
 * dirty check `interrogateGit` uses (`-uno`, ignore untracked). Non-throwing → a failed
 * status resolves `false` (don't block a switch on an inability to read status).
 */
export async function isDirty(cwd: string, opts: GitInfoOptions = {}): Promise<boolean> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  if (!gitAvailable || !cwd) return false;
  const status = await runGit(
    gitBin,
    [
      'status',
      ...(opts.submodules === false ? ['--ignore-submodules=all'] : []),
      '--porcelain',
      '--untracked-files=no',
      '-z',
    ],
    cwd,
    timeoutMs,
  );
  return status.ok ? status.stdout.length > 0 : false;
}

export type SwitchBranchResult = { ok: true } | { ok: false; reason: 'failed'; message: string };

/**
 * Run `git checkout <ref>` out-of-band in `cwd` (never typed into the shell, rejecting option-like names). Non-throwing: a non-zero exit maps to a typed
 * failure carrying git's stderr summary (the one path that surfaces raw git output). The
 * caller MUST validate `ref` against `listBranches` first — this does not re-check it.
 */
export function switchBranch(
  cwd: string,
  ref: string,
  opts: GitInfoOptions = {},
): Promise<SwitchBranchResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const gitBin = opts.gitBin ?? 'git';
  if (!ref || ref.startsWith('-') || ref.includes('\0'))
    return Promise.resolve({ ok: false, reason: 'failed', message: 'Invalid branch.' });
  return runGitBin(gitBin, ['checkout', ref, '--'], {
    cwd,
    timeoutMs,
    maxBuffer: MAX_BUFFER,
  }).then((r) => {
    if (r.ok) return { ok: true };
    const message = (r.stderr.trim() || gitFailureText(r, 'git checkout failed')).split('\n')[0];
    return { ok: false, reason: 'failed', message };
  });
}
