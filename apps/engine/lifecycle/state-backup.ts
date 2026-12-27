import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import type { ServerFile } from '@conduit/workspace/contracts/session-identity';
import { isPreview } from '@conduit/workspace/workbench/changelog';

export const BACKUP_DIR = 'state-backups';
const LAST_START = 'last-start.json';
const MANIFEST = 'backup.json';
const KEEP = 3;

/**
 * What going back to an older version may need (spec 2026-12-26-preview-and-stable §6). A new state file has to be
 * decided on here. Terminal history, logs, tokens and the network identity stay out.
 */
const KEPT: Record<ServerFile, boolean> = {
  'sessions.json': true,
  'server-settings.json': true,
  'projects.json': true,
  'launchers.json': true,
  'timed-messages.json': true,
  'scheduler.json': true,
  'limit-rules.json': true,
  'conduit-mcp/tokens.json': false,
  'conduit-mcp/bindings.json': true,
  'conduit-mcp/messages.log': true,
  'conduit-mcp/requests.json': true,
  'conduit-mcp/policy.json': true,
  'conduit-mcp/policy.last-good.json': true,
  'conduit-mcp/grants.json': true,
  'conduit-mcp/remote-policy.json': true,
  'conduit-mcp/activity/<day>.jsonl': false,
  'conduit-mcp/activity/ask-args.json': false,
  'scrollback-<id>.json': false,
  'server-exhausted.json': false,
  'network/identity.json': false,
  'network/links.json': false,
  'network/guest-links.json': false,
  'network/outbox.json': false,
};
const FILES = [
  ...Object.entries(KEPT).flatMap(([file, kept]) => (kept ? [file] : [])),
  'settings.json',
  'agents.json',
];

interface BackupManifest {
  /** Null when that version didn't say so yet, which only a Stable before the first Preview does. */
  from: string | null;
  to: string;
  at: string;
  /** Each file's format version; null where it has none that can be read. */
  files: Record<string, number | null>;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
function json(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
const numberAt = (value: unknown, key: string) => {
  const found = (value as Record<string, unknown> | null)?.[key];
  return typeof found === 'number' ? found : null;
};
function formatOf(file: string): number | null {
  if (!file.endsWith('.log')) return numberAt(json(file), 'version');
  // Every record says its own, and they are only added to.
  const last = readFileSync(file, 'utf8').trimEnd().split('\n').at(-1) ?? '';
  try {
    return numberAt(JSON.parse(last), 'v');
  } catch {
    return null;
  }
}

/** The newest ones, and always the newest that a Stable left, which is the way back. */
function prune(root: string): void {
  const backups = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const manifest = (name: string) => json(path.join(root, name, MANIFEST)) as BackupManifest | null;
  const complete = backups.filter((name) => manifest(name) !== null);
  const stable = complete.find((name) => {
    const from = manifest(name)?.from;
    return !from || !isPreview(from);
  });
  const keep = new Set([...complete.slice(0, KEEP), stable]);
  for (const name of backups)
    if (!keep.has(name)) rmSync(path.join(root, name), { recursive: true, force: true });
}

/**
 * Before a Preview first reads what another version wrote. Only the engine that won the endpoint calls it, and
 * before it opens any of the files, so nobody writes them meanwhile. Answers the backup's folder, or null for none.
 */
export function backUpState(userData: string, version: string, now = new Date()): string | null {
  const root = path.join(userData, BACKUP_DIR);
  const marker = path.join(root, LAST_START);
  const last = (json(marker) as { version?: unknown } | null)?.version;
  const from = typeof last === 'string' ? last : null;
  if (from === version) return null;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  let made: string | null = null;
  try {
    if (isPreview(version)) made = copyState(userData, root, { from, to: version, now });
  } finally {
    // Also after a failure: from here on the files are this version's.
    atomicWriteFileSync(marker, JSON.stringify({ version }), undefined, { mode: 0o600 });
  }
  return made;
}

function copyState(
  userData: string,
  root: string,
  { from, to, now }: { from: string | null; to: string; now: Date },
): string | null {
  const at = now.toISOString();
  const name = `${at.replace(/[:.]/g, '-')}-from-${from ?? 'stable'}`;
  const partial = path.join(root, `${name}.partial`);
  const files: BackupManifest['files'] = {};
  try {
    for (const file of FILES) {
      const copy = path.join(partial, file);
      mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
      try {
        copyFileSync(path.join(userData, file), copy);
      } catch (error) {
        if (missing(error)) continue;
        throw error;
      }
      chmodSync(copy, 0o600);
      files[file] = formatOf(copy);
    }
    // A new profile has nothing to go back to.
    if (!Object.keys(files).length) {
      rmSync(partial, { recursive: true, force: true });
      return null;
    }
    const manifest: BackupManifest = { from, to, at, files };
    atomicWriteFileSync(path.join(partial, MANIFEST), JSON.stringify(manifest, null, 2));
    renameSync(partial, path.join(root, name));
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  prune(root);
  return path.join(root, name);
}
