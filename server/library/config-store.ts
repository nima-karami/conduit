import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicWriteFileSync } from '../../src/atomic-write';
import type { LibraryConfig, LibrarySource, SaveResult } from '../../src/contracts/library';
import { validateName } from '../../src/library/names';
import { neverServedReason } from '../../src/library/never-served';
import { isInsideRoot, realPathLeaf } from '../../src/path-guard';

const invalid = (message: string): SaveResult => ({ ok: false, reason: 'invalid', message });
const hasNames = (items: { name: string }[]): boolean =>
  items.every(({ name }) => validateName(name)) &&
  new Set(items.map(({ name }) => name.toLowerCase())).size === items.length;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Reject malformed RPC input early. The store still validates what can be saved.
export function isLibraryConfig(value: unknown): value is LibraryConfig {
  return (
    record(value) &&
    typeof value.rev === 'number' &&
    Number.isSafeInteger(value.rev) &&
    value.rev >= 0 &&
    Array.isArray(value.collections) &&
    value.collections.every(
      (collection) =>
        record(collection) &&
        typeof collection.id === 'string' &&
        typeof collection.name === 'string' &&
        Array.isArray(collection.sources) &&
        collection.sources.every(
          (source) =>
            record(source) &&
            typeof source.id === 'string' &&
            typeof source.name === 'string' &&
            (source.kind === 'folder' || source.kind === 'file') &&
            typeof source.path === 'string' &&
            Array.isArray(source.exclude) &&
            source.exclude.every((glob) => typeof glob === 'string'),
        ),
    ) &&
    [value.machineDefaults, value.roleCollections].every(
      (map) =>
        record(map) &&
        Object.values(map).every(
          (ids) => Array.isArray(ids) && ids.every((id) => typeof id === 'string'),
        ),
    )
  );
}

function validate(config: LibraryConfig): string | undefined {
  if (
    !Number.isSafeInteger(config.rev) ||
    config.rev < 0 ||
    !Array.isArray(config.collections) ||
    !config.machineDefaults ||
    typeof config.machineDefaults !== 'object' ||
    Array.isArray(config.machineDefaults) ||
    !config.roleCollections ||
    typeof config.roleCollections !== 'object' ||
    Array.isArray(config.roleCollections) ||
    !hasNames(config.collections)
  )
    return 'Collections need unique valid names.';
  const collections = new Set<string>();
  const sources = new Set<string>();
  for (const collection of config.collections) {
    if (
      !/^c-[0-9a-f]{8}$/.test(collection.id) ||
      collections.has(collection.id) ||
      !Array.isArray(collection.sources) ||
      !hasNames(collection.sources)
    )
      return 'Invalid collection or source names.';
    collections.add(collection.id);
    for (const source of collection.sources) {
      if (
        typeof source.path !== 'string' ||
        !/^s-[0-9a-f]{8}$/.test(source.id) ||
        sources.has(source.id) ||
        !path.isAbsolute(source.path) ||
        !['file', 'folder'].includes(source.kind) ||
        !Array.isArray(source.exclude) ||
        !source.exclude.every((glob) => typeof glob === 'string' && !/[\r\n\0]/.test(glob))
      ) {
        return 'Invalid source.';
      }
      sources.add(source.id);
      if (neverServedReason(source.path, source.path))
        return 'Conduit never shares credential folders.';
    }
    const seen: LibrarySource[] = [];
    for (const source of collection.sources) {
      const included = seen.find(
        (previous) =>
          isInsideRoot(source.path, previous.path) || isInsideRoot(previous.path, source.path),
      );
      if (included) return `Already included through ${included.name}.`;
      seen.push(source);
    }
  }
  if (
    Object.values(config.machineDefaults).some(
      (ids) => !Array.isArray(ids) || ids.some((id) => !collections.has(id)),
    )
  )
    return 'Unknown collection in machine defaults.';
  if (
    Object.values(config.roleCollections).some(
      (ids) => !Array.isArray(ids) || ids.some((id) => !collections.has(id)),
    )
  )
    return 'Unknown collection in role access.';
}

export class LibraryConfigStore {
  #config: LibraryConfig = { rev: 0, collections: [], machineDefaults: {}, roleCollections: {} };
  #file: string;
  readonly privateRoot: string;

  constructor(userData: string) {
    this.privateRoot = realPathLeaf(userData);
    this.#file = path.join(this.privateRoot, 'library', 'library.json');
    try {
      const config: LibraryConfig = JSON.parse(fs.readFileSync(this.#file, 'utf8'));
      if (!validate(config)) this.#config = config;
      else console.warn('Library config is invalid.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.warn('Library config could not be loaded.');
    }
  }

  get config(): LibraryConfig {
    return this.#config;
  }

  save(next: LibraryConfig): SaveResult {
    if (next.rev !== this.#config.rev)
      return { ok: false, reason: 'stale_rev', message: 'Reload Library settings.' };
    try {
      const config = structuredClone(next);
      const retained = new Set(config.collections.map(({ id }) => id));
      const deleted = new Set(
        this.#config.collections.map(({ id }) => id).filter((id) => !retained.has(id)),
      );
      for (const map of [config.machineDefaults, config.roleCollections]) {
        for (const [key, ids] of Object.entries(map)) {
          if (Array.isArray(ids)) map[key] = ids.filter((id) => !deleted.has(id));
        }
      }
      const error = validate(config);
      if (error) return invalid(error);
      for (const collection of config.collections) {
        for (const source of collection.sources) {
          if (isInsideRoot(source.path, this.privateRoot))
            return invalid('Conduit never shares its private data folder.');
          const existing = this.#config.collections
            .flatMap(({ sources }) => sources)
            .find(
              ({ id, path: previous, kind }) =>
                id === source.id && previous === source.path && kind === source.kind,
            );
          if (existing) continue;
          const real = realPathLeaf(source.path);
          if (isInsideRoot(real, this.privateRoot))
            return invalid('Conduit never shares its private data folder.');
          if (neverServedReason(real, real))
            return invalid('Conduit never shares credential folders.');
          const stat = fs.statSync(real);
          if (!(source.kind === 'folder' ? stat.isDirectory() : stat.isFile()))
            return invalid('Invalid source type.');
          fs.accessSync(real, fs.constants.R_OK);
          source.path = real;
        }
      }
      const normalizedError = validate(config);
      if (normalizedError) return invalid(normalizedError);
      config.rev++;
      fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 });
      atomicWriteFileSync(this.#file, JSON.stringify(config), fs, { mode: 0o600 });
      this.#config = config;
      return { ok: true, rev: config.rev };
    } catch {
      return invalid('Could not save Library settings. Check that the sources are readable.');
    }
  }
}
