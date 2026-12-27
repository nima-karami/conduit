// The Workspace Trust store: which folders the user trusts to run their own tools (language
// servers). Pure — the host persists it in userData, never in a repo.
// See docs/specs/archive/2026-09-23-workspace-trust.md §2.
import { posix, win32 } from 'node:path';
import { canonicalPath, hasDotSegment } from '@conduit/workspace/canonical-path';
import { type HostPlatform, isAbsoluteFor } from '@conduit/workspace/lsp-binary';
import { isWithin } from './lsp-root';

export interface TrustStore {
  /** Trusted folders in the canonical spelling. A folder covers everything under it. */
  readonly trusted: readonly string[];
  /** Folders trusted by the name of a link. Apart from `trusted`, so that removing a link leaves
   *  its real folder trusted if someone trusted that by itself. */
  readonly links?: readonly TrustedLink[];
}
/** `real`: where the link led when it was trusted. It covers that folder, not wherever it leads now. */
export interface TrustedLink {
  readonly path: string;
  readonly real: string;
}

/** The canonical spelling of an admissible folder, or null (relative, or has `.`/`..`). */
function folderKey(raw: string, platform: HostPlatform): string | null {
  // `\\?\C:\x` and `\\?\UNC\srv\s` name the same folders as `C:\x` and `\\srv\s`; left as spelled
  // they'd compare unequal and slip past the root/home bounds.
  const path =
    platform === 'win32' ? raw.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '') : raw;
  if (!isAbsoluteFor(path, platform) || hasDotSegment(path)) return null;
  const spelled = platform === 'win32' ? canonicalPath(path) : path;
  const trimmed = spelled.replace(/[\\/]+$/, '');
  if (trimmed === '') return spelled;
  // A bare drive (`G:`) would read as drive-relative; keep its root separator.
  return /^[a-zA-Z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed;
}

export const sameFolder = (a: string, b: string, platform: HostPlatform) =>
  isWithin(a, b, platform) && isWithin(b, a, platform);

export function isTrusted(store: TrustStore, path: string, platform: HostPlatform): boolean {
  const key = folderKey(path, platform);
  if (key === null) return false;
  const folders = [...store.trusted, ...(store.links ?? []).flatMap((l) => [l.path, l.real])];
  return folders.some((t) => isWithin(key, t, platform));
}

/** The folder has to be trusted by its name and at the place that leads to now. A link's own name says
 *  nothing about that place: another folder can stand there since. */
export function isTrustedAt(
  store: TrustStore,
  path: string,
  real: string,
  platform: HostPlatform,
): boolean {
  const places = { trusted: [...store.trusted, ...(store.links ?? []).map((l) => l.real)] };
  return isTrusted(store, path, platform) && isTrusted(places, real, platform);
}

/** What a person trusted, by the name they know it by. */
export function trustedFolders(store: TrustStore): string[] {
  return [...store.trusted, ...(store.links ?? []).map((l) => l.path)];
}

const withLinks = (trusted: readonly string[], links: readonly TrustedLink[]): TrustStore =>
  links.length > 0 ? { trusted, links } : { trusted };

export function addTrusted(store: TrustStore, path: string, platform: HostPlatform): TrustStore {
  const key = folderKey(path, platform);
  if (key === null || store.trusted.some((t) => sameFolder(t, key, platform))) return store;
  return withLinks(
    [...store.trusted, key],
    (store.links ?? []).filter((l) => !sameFolder(l.path, key, platform)),
  );
}

/** In place of whatever this name stood for before. */
export function addTrustedLink(
  store: TrustStore,
  link: TrustedLink,
  platform: HostPlatform,
): TrustStore {
  const path = folderKey(link.path, platform);
  const real = folderKey(link.real, platform);
  if (path === null || real === null) return store;
  const other = (name: string) => !sameFolder(name, path, platform);
  return withLinks(store.trusted.filter(other), [
    ...(store.links ?? []).filter((l) => other(l.path)),
    { path, real },
  ]);
}

export function removeTrusted(store: TrustStore, path: string, platform: HostPlatform): TrustStore {
  const key = folderKey(path, platform);
  if (key === null) return store;
  const other = (name: string) => !sameFolder(name, key, platform);
  return withLinks(
    store.trusted.filter(other),
    // A link that leads here would keep the folder trusted.
    (store.links ?? []).filter((l) => other(l.path) && other(l.real)),
  );
}

/** The folder "Trust Parent Folder" would record — or null when that parent is a filesystem
 *  root (drive, `/`, UNC share) or the home directory: trusting either would trust nearly
 *  everything the user has, which no one means by "the parent of this project". */
export function parentFolder(
  folder: string,
  platform: HostPlatform,
  homeDir: string,
): string | null {
  const key = folderKey(folder, platform);
  if (key === null) return null;
  const path = platform === 'win32' ? win32 : posix;
  const up = path.dirname(key);
  if (up === key) return null;
  const upKey = folderKey(up, platform);
  if (upKey === null) return null;
  const isRoot = sameFolder(upKey, path.parse(upKey).root, platform);
  const home = folderKey(homeDir, platform);
  // Containing home counts too: a project AT home would otherwise offer `C:\Users` / `/home`.
  if (isRoot || (home !== null && isWithin(home, upKey, platform))) return null;
  return upKey;
}

export function parseTrustStore(raw: string, platform: HostPlatform): TrustStore {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { trusted: [] };
  }
  const { trusted: list, links } = (data ?? {}) as { trusted?: unknown; links?: unknown };
  if (!Array.isArray(list)) return { trusted: [] };
  let store: TrustStore = { trusted: [] };
  for (const p of list) if (typeof p === 'string') store = addTrusted(store, p, platform);
  for (const l of Array.isArray(links) ? links : [])
    if (typeof l?.path === 'string' && typeof l.real === 'string')
      store = addTrustedLink(store, l, platform);
  return store;
}

export function serializeTrustStore(store: TrustStore): string {
  return `${JSON.stringify(withLinks(store.trusted, store.links ?? []), null, 2)}\n`;
}
