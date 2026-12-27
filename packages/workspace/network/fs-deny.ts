import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { runGit, withGitEnv } from '@conduit/git/git-exec';
import { GIT_TIMEOUT } from '@conduit/protocol/git';
import { privatePath } from '@conduit/protocol/network/library-policy';

// The credential and agent-config stores B never serves, even inside a session's own folders
// (spec 5.3, plan decision 3). Matched on segments, not substrings, so `.sshd_config` or
// `myenv/` are not caught by accident; the lone exception is `.env*`, which is a prefix on the
// basename on purpose (`.env`, `.env.local`, `.env.production`).

// `.git` too: a peer that could read or write it could point the served git reads anywhere, or
// craft objects that show denied content under a harmless name (CON-45 G1 re-review).
const SEGMENT_DENY = new Set(['.ssh', '.gnupg', '.codex', '.cursor', '.git']);
/** An item on its way to a new name. Until it was looked through again, nobody else may read it there. */
export const STAGED_PREFIX = '.conduit-moving-';
const SEGMENT_PREFIX_DENY = ['.claude', STAGED_PREFIX];
/** Windows spellings are case-insensitive and can use backslashes. */
const isWindowsStyle = (p: string): boolean => /^[a-zA-Z]:/.test(p) || p.includes('\\');

const startsWithRun = (segs: readonly string[], i: number, run: readonly string[]): boolean =>
  run.every((s, k) => segs[i + k] === s);

/** True when an absolute path names a deny-listed entry, lexically. The caller checks the real path too. */
export function isDenied(absPath: string, foldCase: boolean | undefined, profile: string): boolean {
  return createPathCheck(profile, foldCase)(absPath);
}

function profilePaths(profile: string) {
  if (!profile) return [''];
  try {
    const real = realpathSync.native(profile);
    return real === profile ? [profile] : [profile, real];
  } catch (error) {
    // A new profile may not exist yet. Other lookup failures must fail closed.
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [profile] : [''];
  }
}
export function createPathCheck(profile: string, foldCase?: boolean) {
  const paths = profilePaths(profile);
  return (path: string) => matches(path, foldCase, paths);
}

function foldedPath(path: string) {
  return path
    .replaceAll('\\', '/')
    .replace(/^\/\/[?.]\//, '')
    .normalize('NFC')
    .split('/')
    .filter(Boolean)
    .map((s) =>
      s
        .toUpperCase()
        .toLowerCase()
        .replace(/[. ]+$/u, ''),
    );
}
function matches(
  absPath: string,
  foldCase = process.platform === 'darwin',
  profiles: Iterable<string>,
) {
  if (privatePath(absPath)) return true;
  const folded = foldedPath(absPath);
  for (const profile of profiles) {
    const root = foldedPath(profile);
    if (startsWithRun(folded, 0, root)) return true;
  }
  const segments = isWindowsStyle(absPath) || foldCase ? folded : absPath.split('/');
  return segments.some(
    (s) => SEGMENT_DENY.has(s) || SEGMENT_PREFIX_DENY.some((prefix) => s.startsWith(prefix)),
  );
}

// Legacy serving paths span several modules. Scope the profiles to the lifetime of their Engine.
const activeProfiles = new Map<string, number>();
export function protectProfile(profile: string) {
  const paths = profilePaths(profile);
  for (const path of paths) activeProfiles.set(path, (activeProfiles.get(path) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const profile of paths) {
      const count = activeProfiles.get(profile) ?? 0;
      if (count <= 1) activeProfiles.delete(profile);
      else activeProfiles.set(profile, count - 1);
    }
  };
}
export function isEnginePathDenied(path: string) {
  return matches(path, undefined, activeProfiles.keys());
}

function gitStat(file: string, follow = true) {
  try {
    return (follow ? statSync : lstatSync)(file, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
    return undefined;
  }
}

// A link can be replaced even when both its original spelling and final target
// are outside a share. Keep each link name and resolve .. only after following it.
export function gitPathSteps(file: string): string[] {
  const steps: string[] = [];
  let at = path.parse(file).root;
  if (!at) throw Error('Expected an absolute Git path.');
  const split = (file: string) => file.slice(path.parse(file).root.length).split(path.sep);
  const pending = split(file).reverse();
  while (pending.length) {
    const part = pending.pop();
    if (!part || part === '.') continue;
    at = path.join(at, part);
    if (!gitStat(at, false)?.isSymbolicLink()) continue;
    if (steps.length >= 40) throw Error('Too many links in Git path.');
    steps.push(at);
    const target = readlinkSync(at);
    at = path.parse(target).root || path.dirname(at);
    pending.push(...split(target).reverse());
  }
  steps.push(at);
  return steps;
}

export function gitInclude(source: string | undefined, value: string) {
  if (!value || value.startsWith('%(')) return null;
  if (value.startsWith('~/')) return homedir() + path.sep + value.slice(2);
  if (value.startsWith('~')) return null;
  if (path.isAbsolute(value)) return value;
  return source ? path.dirname(source) + path.sep + value : null;
}

// Count names in flight until the write settles. Two clients can supply the last
// two pieces before either is visible on disk.
const pendingParts = new Map<string, number>();
export function gitDirectory(dir: string) {
  return (
    gitStat(dir)?.isDirectory() &&
    statSync(path.join(dir, 'HEAD'), { throwIfNoEntry: false })?.isFile() &&
    statSync(path.join(dir, 'objects'), { throwIfNoEntry: false })?.isDirectory() &&
    statSync(path.join(dir, 'refs'), { throwIfNoEntry: false })?.isDirectory()
  );
}

// Per operation only. The read policy above deliberately stays independent.
export function createGitProtection() {
  const home = homedir();
  const global = [
    path.join(home, '.gitconfig'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'git', 'config'),
  ];
  if (process.env.GIT_CONFIG_GLOBAL) global.push(path.resolve(process.env.GIT_CONFIG_GLOBAL));
  const key = (file: string) => foldedPath(file).join('/');
  const settings = new Set<string>();
  const parents = new Set<string>();
  function add(file: string) {
    for (const step of gitPathSteps(file)) {
      settings.add(key(step));
      for (let dir = path.dirname(step); dir !== path.dirname(dir); dir = path.dirname(dir))
        parents.add(key(dir));
    }
  }
  for (const file of global) add(file);
  // Git parses quoting and continuations. Walk directives explicitly so missing,
  // empty and conditionally included files are protected before their first use.
  async function includes() {
    const seen = new Set<string>();
    for (const file of global) {
      if (seen.has(file)) continue;
      if (seen.size >= 256) throw Error('Too many Git configuration files.');
      seen.add(file);
      if (!gitStat(file)?.isFile()) continue;
      const result = await withGitEnv({}, () =>
        runGit(['config', '--file', file, '--no-includes', '--list', '-z'], {
          cwd: home,
          timeoutMs: GIT_TIMEOUT.metadata,
        }),
      );
      if (!result.ok || result.truncated) throw Error('Cannot read Git configuration.');
      for (const entry of result.stdout.split('\0')) {
        const nl = entry.indexOf('\n');
        if (nl < 0 || !/^include(?:if\..+)?\.path$/s.test(entry.slice(0, nl))) continue;
        const target = gitInclude(file, entry.slice(nl + 1));
        if (!target) throw Error('Cannot resolve Git configuration.');
        add(target);
        global.push(target);
      }
    }
  }
  /** One for each operation, for it remembers which folders are Git's. */
  function check() {
    const folders = new Map<string, boolean>();
    const resolved = new Map<string, string[]>();
    function protectedPath(file: string) {
      if (foldedPath(file).includes('.git')) return true;
      for (let dir = file; dir !== path.dirname(dir); dir = path.dirname(dir)) {
        if (settings.has(key(dir)) || gitDirectory(dir)) return true;
      }
      return false;
    }
    function inProtectedFolder(dir: string): boolean {
      if (dir === path.dirname(dir)) return false;
      let blocked = folders.get(dir);
      if (blocked === undefined) {
        blocked =
          settings.has(key(dir)) || gitDirectory(dir) || inProtectedFolder(path.dirname(dir));
        folders.set(dir, blocked);
      }
      return blocked;
    }
    // A tree walk already knows the parent and entry type. Don't stat each regular file.
    function entry(file: string, directory: boolean) {
      const name = key(file);
      return (
        settings.has(name) ||
        parents.has(name) ||
        foldedPath(file).includes('.git') ||
        inProtectedFolder(directory ? file : path.dirname(file))
      );
    }
    const parts = new Set<string>();
    function completes(file: string) {
      for (let at = file; at !== path.dirname(at); at = path.dirname(at)) {
        const part = path.basename(at).toLowerCase();
        if (part !== 'head' && part !== 'objects' && part !== 'refs') continue;
        const dir = path.dirname(at);
        const prefix = `${key(dir)}/`;
        parts.add(prefix + part);
        const present = (name: string) =>
          parts.has(prefix + name) || pendingParts.has(prefix + name);
        if (
          (present('head') || gitStat(path.join(dir, 'HEAD'))?.isFile()) &&
          (present('objects') || gitStat(path.join(dir, 'objects'))?.isDirectory()) &&
          (present('refs') || gitStat(path.join(dir, 'refs'))?.isDirectory())
        )
          return true;
      }
      return false;
    }
    function reserve() {
      const keys = [...parts];
      for (const k of keys) pendingParts.set(k, (pendingParts.get(k) ?? 0) + 1);
      return () => {
        for (const k of keys) {
          const count = pendingParts.get(k) ?? 0;
          if (count > 1) pendingParts.set(k, count - 1);
          else pendingParts.delete(k);
        }
      };
    }
    function blocked(file: string) {
      return entry(file, !!gitStat(file, false)?.isDirectory()) || completes(file);
    }
    function blocks(file: string) {
      const dir = path.dirname(file);
      let steps = resolved.get(dir);
      if (!steps) {
        steps = gitPathSteps(dir);
        resolved.set(dir, steps);
      }
      const real = path.join(steps[steps.length - 1], path.basename(file));
      if (
        steps.slice(0, -1).some((step) => entry(step, false)) ||
        blocked(file) ||
        (real !== file && blocked(real))
      )
        return true;
      return !!gitStat(real, false)?.isSymbolicLink() && gitPathSteps(real).some(blocked);
    }
    return { protectedPath, blocks: Object.assign(blocks, { entry, reserve }) };
  }
  return { includes, check, ...check() };
}

type Policy = { policy: ReturnType<typeof createGitProtection>; problem?: unknown };
let reading: Promise<unknown> = Promise.resolve();
let next: Promise<Policy> | undefined;
// Reading starts Git, and one client may send 64 changes at once. Those that come
// together share a reading, but only one that begins after they came.
function settingsNow() {
  next ??= reading.then(() => {
    next = undefined;
    const read = (async () => {
      const policy = createGitProtection();
      try {
        await policy.includes();
        return { policy };
      } catch (problem) {
        return { policy, problem };
      }
    })();
    // The caller has the failure. The next read only waits for this one.
    reading = read.catch(() => {});
    return read;
  });
  return next;
}

/** One predicate per change set. Pass each absolute destination, including missing files.
 * Supply a warning handler to keep ordinary writes available when Git settings cannot be read. */
export async function gitWriteDenied(warn?: () => void) {
  const { policy, problem } = await settingsNow();
  if (problem) {
    if (!warn) throw problem;
    warn();
  }
  return policy.check().blocks;
}
