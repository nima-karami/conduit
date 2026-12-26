import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Principal } from '@conduit/protocol/network/access';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import type { NetworkView, SessionReader } from '../compose/module';
import { createLibraryMachine } from './machine';
import { type AgentHomes, removeLibrarySettings } from './materializer';
import type { LibraryCloud } from './mirror';
import { createLibraryModule } from './reader';

function checkDirectory(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw Error('Unexpected Library path.');
  return !!info;
}
function base(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const parent = join(realpathSync.native(directory), 'library');
  checkDirectory(parent);
  return parent;
}
function location(parent: string, person: string, suffix = '') {
  const account = createHash('sha256').update(person).digest('hex') + suffix;
  return {
    parent,
    person,
    directory: join(parent, account),
    marker: join(parent, `${account}.remove`),
  };
}
type Copy = ReturnType<typeof location>;
export class LibrarySettingsRemaining extends Error {}
// A locked folder can survive even a rename on Windows. Its removal marker
// belongs to that copy alone, so a later retry cannot erase a newer copy.
const markerPattern = /^[a-f0-9]{64}(-[a-f0-9]{32})?\.remove$/;
function active(parent: string, person: string) {
  const original = location(parent, person);
  const fresh = readdirSync(parent).filter(
    (name) =>
      /^[a-f0-9]{64}-[a-f0-9]{32}$/.test(name) &&
      join(parent, name.slice(0, 64)) === original.directory,
  );
  for (const name of fresh) {
    const copy = location(parent, person, name.slice(64));
    if (!lstatSync(copy.marker, { throwIfNoEntry: false })) return copy;
  }
  return original;
}
function moveObstruction(marker: string) {
  const parent = dirname(marker);
  renameSync(marker, join(parent, `unexpected-${randomUUID()}`));
  flush(parent);
}
function marked(parent: string, name: string) {
  const match = markerPattern.exec(name);
  if (!match) return;
  const marker = join(parent, name);
  const entry = lstatSync(marker);
  if (entry.isDirectory()) moveObstruction(marker);
  if (!entry.isFile()) throw Error('Invalid removal marker.');
  const copy = location(parent, readFileSync(marker, 'utf8'), match[1]);
  if (copy.marker !== marker) throw Error('Invalid removal marker.');
  return copy;
}

// The Library folder itself can be read-only. Keep a second route to the
// marker in the engine data folder until the normal marker is durable.
function restoreMarkers(parent: string) {
  const data = dirname(parent);
  let restored = false;
  for (const entry of readdirSync(data, { withFileTypes: true })) {
    if (!entry.name.startsWith('library-')) continue;
    const name = entry.name.slice('library-'.length);
    const match = markerPattern.exec(name);
    if (!match) continue;
    if (!entry.isFile()) throw Error('Invalid fallback marker.');
    const file = join(data, entry.name);
    const copy = location(parent, readFileSync(file, 'utf8'), match[1]);
    if (basename(copy.marker) !== name) throw Error('Invalid fallback marker.');
    if (lstatSync(copy.marker, { throwIfNoEntry: false })?.isDirectory())
      moveObstruction(copy.marker);
    mark(copy);
    unlinkSync(file);
    flush(data);
    restored = true;
  }
  return restored;
}

function opening(parent: string, person: string, homes?: AgentHomes) {
  if (restoreMarkers(parent)) throw Error('Previous Library removal was interrupted.');
  // Different accounts can write identical blocks into the same profile.
  // Retire every old journal before giving a new connection access to it.
  if (!checkDirectory(parent)) return location(parent, person);
  for (const name of readdirSync(parent)) {
    let old: Copy | undefined;
    try {
      old = marked(parent, name);
    } catch {
      // Cleanup reports a marker nobody can read, and never uses the journal behind it.
      continue;
    }
    if (!old || !checkDirectory(old.directory)) continue;
    const apply = join(old.directory, 'apply');
    try {
      removeLibrarySettings(apply, old.person, homes);
    } catch {
      checkDirectory(apply);
      renameSync(apply, join(parent, `settings-${randomUUID()}`));
      flush(old.directory);
      flush(parent);
    }
  }
  const copy = active(parent, person);
  if (!lstatSync(copy.marker, { throwIfNoEntry: false })) return copy;
  return location(parent, person, `-${randomBytes(16).toString('hex')}`);
}
function flush(parent: string) {
  if (process.platform === 'win32') return;
  const fd = openSync(parent, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function mark({ parent, marker, person }: Copy) {
  checkDirectory(parent);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  atomicWriteFileSync(marker, person, undefined, { mode: 0o600, syncData: true });
  flush(parent);
}
async function finish(
  { directory, marker, parent, person }: Copy,
  homes?: AgentHomes,
  recovering = false,
) {
  checkDirectory(parent);
  if (checkDirectory(directory)) {
    try {
      removeLibrarySettings(join(directory, 'apply'), person, homes);
    } catch {
      if (!recovering) {
        // Retain the journal for one retry, independently of any locked database file.
        const erasures = await Promise.allSettled(
          [
            'mirror.key',
            'library.sqlite',
            'library.sqlite-wal',
            'library.sqlite-shm',
            'library.sqlite-journal',
          ].map((name) => rm(join(directory, name), { force: true })),
        );
        const settings = new LibrarySettingsRemaining('Could not remove all Library settings.');
        const errors = erasures.flatMap((result) =>
          result.status === 'rejected' ? [result.reason] : [],
        );
        if (errors.length) throw new AggregateError([settings, ...errors]);
        throw settings;
      }
      // This name also records a warning if we crash before reporting the loss.
      const aside = join(parent, `settings-${randomUUID()}`);
      renameSync(directory, aside);
      flush(parent);
      unlinkSync(marker);
      flush(parent);
      await rm(aside, { recursive: true, force: true, maxRetries: 3 });
      throw new LibrarySettingsRemaining('Some Library settings could not be removed.');
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    flush(parent);
  }
  if (
    lstatSync(marker, { throwIfNoEntry: false })?.isFile() &&
    readFileSync(marker, 'utf8') === person
  ) {
    unlinkSync(marker);
    flush(parent);
  }
}

function markForRemoval(copy: Copy) {
  try {
    mark(copy);
  } catch (error) {
    const data = dirname(copy.parent);
    atomicWriteFileSync(join(data, `library-${basename(copy.marker)}`), copy.person, undefined, {
      mode: 0o600,
      syncData: true,
    });
    flush(data);
    throw error;
  }
}
async function erase(copy: Copy, homes?: AgentHomes, close?: () => Promise<void>) {
  try {
    markForRemoval(copy);
  } finally {
    try {
      await close?.();
    } finally {
      await finish(copy, homes);
    }
  }
}

// A live copy belongs to its connection. Only that connection can sign it
// out, even if an earlier removal has already consumed its marker.
const openCopies = new Map<string, Copy>();

/** Whether there is anything to read, without making a folder or a key for whoever has none. */
export function hasLibraryCopy(directory: string, person: string) {
  const parent = base(directory);
  if (!checkDirectory(parent)) return false;
  const copy = active(parent, person);
  return (
    !lstatSync(copy.marker, { throwIfNoEntry: false }) &&
    existsSync(join(copy.directory, 'library.sqlite'))
  );
}

/** For a closed Library, including one whose database can no longer open. */
export async function removeLibraryCopy(directory: string, person: string, homes?: AgentHomes) {
  const parent = base(directory);
  restoreMarkers(parent);
  if (!checkDirectory(parent)) return;
  const original = location(parent, person);
  checkDirectory(original.directory);
  const pending = readdirSync(parent)
    .filter((name) => name.startsWith(basename(original.directory)))
    .map((name) => marked(parent, name))
    .filter((copy): copy is Copy => !!copy);
  if (pending.length) {
    for (const copy of pending) await finish(copy, homes);
    return;
  }
  const copy = active(parent, person);
  if (!openCopies.has(copy.directory) && checkDirectory(copy.directory)) await erase(copy, homes);
}

/** The key file may no longer say whose copies these were. The apply folders still name their owners. */
export async function removeLibraryCopies(directory: string, homes?: AgentHomes) {
  const parent = base(directory);
  if (!checkDirectory(parent)) return;
  const errors: unknown[] = [];
  try {
    await finishLibraryRemovals(directory, homes);
  } catch (error) {
    errors.push(error);
  }
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    const match = /^([a-f0-9]{64})(-[a-f0-9]{32})?$/.exec(entry.name);
    if (!match) continue;
    const path = join(parent, entry.name);
    if (openCopies.has(path)) continue;
    try {
      const apply = join(path, 'apply');
      let copy: Copy | undefined;
      if (entry.isDirectory() && checkDirectory(apply)) {
        for (const network of readdirSync(apply, { withFileTypes: true })) {
          if (!network.isDirectory()) continue;
          const owner = readdirSync(join(apply, network.name)).find(
            (person) => location(parent, person, match[2]).directory === path,
          );
          if (owner !== undefined) {
            copy = location(parent, owner, match[2]);
            break;
          }
        }
      }
      if (copy) await erase(copy, homes);
      else await rm(path, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Could not remove all local Library copies.');
}

export async function finishLibraryRemovals(directory: string, homes?: AgentHomes) {
  const parent = base(directory);
  let failed = restoreMarkers(parent);
  if (!checkDirectory(parent)) return;
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    try {
      if (/^settings-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(entry.name)) {
        failed = true;
        if (entry.isDirectory())
          await rm(join(parent, entry.name), { recursive: true, force: true, maxRetries: 3 });
        continue;
      }
      const copy = marked(parent, entry.name);
      if (copy) await finish(copy, homes, true);
    } catch {
      failed = true;
    }
  }
  if (failed) throw Error('Could not finish removing the local Library.');
}

function mirrorKey(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'mirror.key');
  try {
    writeFileSync(file, randomBytes(32), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
  return readFileSync(file);
}

/** Of the agents whose folder is on this machine. An agent that isn't installed gets no folder from us. */
function profilesOf(homes: AgentHomes, defaultClaudeHome = false) {
  const claude = resolve(homes.claude);
  const codex = resolve(homes.codex);
  return {
    ...(existsSync(claude) && { claude: { root: claude, defaultClaudeHome } }),
    ...(existsSync(codex) && { codex: { root: codex } }),
  };
}

export function composeLibrary(d: {
  cloud: LibraryCloud;
  network: NetworkView;
  sessions: SessionReader;
  directory: string;
  homes?: AgentHomes;
  /** This computer's own collections, read beside the network's. */
  local?: Parameters<typeof createLibraryModule>[0]['local'];
  /** Claude Code keeps its registrations beside its folder only where nobody moved that folder. */
  defaultClaudeHome?: boolean;
  /** Opened before the Cloud listed the networks: nothing is applied to any agent's settings. */
  heldOnly?: boolean;
}) {
  const identity = d.network.self();
  if (!identity) throw Error('Sign in to use Library.');
  const { person } = identity;
  const own = d.heldOnly ? undefined : d.network.networks()?.find((n) => n.owner === person);
  const settings =
    d.homes && own
      ? { person, network: own.id, profiles: profilesOf(d.homes, d.defaultClaudeHome) }
      : undefined;
  const copy = opening(base(d.directory), person, d.homes);
  const { directory } = copy;
  checkDirectory(directory);
  let retired = false;
  let signingOut: Promise<void> | undefined;
  const self = () => {
    if (retired) return null;
    const current = d.network.self();
    return current?.person === identity.person && current.device === identity.device
      ? current
      : null;
  };
  const network: NetworkView = {
    self,
    networks: () => (self() ? d.network.networks() : null),
    onEvent: (fn) => d.network.onEvent(fn),
  };
  const key = mirrorKey(directory);
  const reader = createLibraryModule({ ...d, directory, key, network, settings });
  openCopies.set(directory, copy);
  const module = {
    ...reader,
    close: () =>
      reader.close().finally(() => {
        if (openCopies.get(directory) === copy) openCopies.delete(directory);
        key.fill(0);
      }),
  };
  async function retryRemoval() {
    checkDirectory(copy.parent);
    restoreMarkers(copy.parent);
    if (
      lstatSync(copy.marker, { throwIfNoEntry: false }) &&
      marked(copy.parent, basename(copy.marker))
    )
      await finish(copy, d.homes);
  }
  function signOut() {
    const retry = retired;
    retired = true;
    signingOut ??= (retry ? retryRemoval() : erase(copy, d.homes, () => module.close())).catch(
      () => {
        signingOut = undefined;
        throw Error('Could not finish removing the local Library.');
      },
    );
    return signingOut;
  }
  function machine(caller: Principal | 'local', pick?: () => Promise<string | null>) {
    return createLibraryMachine(
      {
        folders: module.folders,
        imports: module.imports,
        queued: module.queued,
        refused: module.refused,
        saved: module.saved,
        savedFile: module.savedFile,
        client: module.cloud,
        settings: settings &&
          module.settings && { person, network: settings.network, actions: module.settings },
        self: () => self()?.person,
        networks: () => network.networks() ?? null,
        roles: () => [
          ...new Set(
            d.sessions
              .all()
              .map((id) => d.sessions.role(id))
              .filter(Boolean),
          ),
        ],
        async pick() {
          if (!pick) throw Error('Choose a folder in the app.');
          return pick();
        },
      },
      caller,
    );
  }
  return { module, machine, signOut };
}
