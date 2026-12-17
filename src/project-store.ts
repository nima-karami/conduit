import type { FileRead } from './config';
import { normalizeProjectName } from './project-name';
import {
  isSpaceSyncBody,
  nextStamp,
  SPACE_ID_CHARS,
  SPACE_TOMBSTONES_MAX,
  type SpaceBook,
  type SpaceTombstone,
  type StoredSpace,
} from './space-sync';
import type { Project } from './types';

const VERSION = 1;
const UNTITLED = 'Untitled project';

type ParsedSpace = Project & Partial<Pick<StoredSpace, 'sharedIds' | 'stamp' | 'fresh' | 'held'>>;
type ParsedBook = { projects: ParsedSpace[]; tombstones: SpaceTombstone[]; peers: string[] };

export type ProjectsLoad =
  | { kind: 'absent' }
  | ({ kind: 'ok' } & ParsedBook)
  | { kind: 'corrupt' }
  | { kind: 'future'; version: number }
  | { kind: 'unreadable'; code: string };

const byOrder = (a: Project, b: Project) => a.order - b.order;

/** See mf-model spec §2.3 "projects.json read". */
export function parseProjects(read: FileRead): ProjectsLoad {
  if (read.kind !== 'text') return read;
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    return { kind: 'corrupt' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'corrupt' };
  const { version, projects, tombstones, peers } = parsed as Record<string, unknown>;
  if (typeof version !== 'number' || Number.isNaN(version)) return { kind: 'corrupt' };
  if (version > VERSION) return { kind: 'future', version };
  if (version !== VERSION || !Array.isArray(projects)) return { kind: 'corrupt' };

  const seen = new Set<string>();
  const kept: ParsedSpace[] = [];
  for (const entry of projects) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, name, order, sharedIds, stamp, fresh, held } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue;
    seen.add(id);
    const trimmed = typeof name === 'string' ? name.trim() : '';
    const record = {
      first: false,
      records: [{ ids: sharedIds, name: '', stamp, deleted: true, fresh: false }],
    };
    const [metadata] = isSpaceSyncBody(record) ? record.records : [];
    const heldBy = held && typeof held === 'object' && 'by' in held ? held.by : undefined;
    kept.push({
      id,
      name: trimmed || UNTITLED,
      order: typeof order === 'number' && Number.isFinite(order) ? order : Infinity,
      ...(metadata && typeof fresh === 'boolean'
        ? {
            sharedIds: [...metadata.ids].sort(),
            stamp: metadata.stamp,
            fresh,
            ...(machineName(heldBy) ? { held: { by: heldBy } } : {}),
          }
        : {}),
    });
  }
  kept.sort(byOrder);
  const deleted = (Array.isArray(tombstones) ? tombstones : []).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const { ids, stamp } = entry as Record<string, unknown>;
    const body = { first: false, records: [{ ids, name: '', stamp, deleted: true, fresh: false }] };
    if (!isSpaceSyncBody(body)) return [];
    return body.records.map((record) => ({ ids: [...record.ids].sort(), stamp: record.stamp }));
  });
  return {
    kind: 'ok',
    projects: kept.map((p, i) => ({ ...p, order: i })),
    tombstones: capTombstones(deleted),
    peers: Array.isArray(peers) ? [...new Set(peers.filter(machineName))] : [],
  };
}

function machineName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= SPACE_ID_CHARS &&
    !/\p{Cc}/u.test(value)
  );
}

function capTombstones(tombstones: SpaceTombstone[]): SpaceTombstone[] {
  if (tombstones.length <= SPACE_TOMBSTONES_MAX) return tombstones;
  return tombstones
    .sort(
      (a, b) =>
        b.stamp.n - a.stamp.n || (a.stamp.by < b.stamp.by ? 1 : a.stamp.by > b.stamp.by ? -1 : 0),
    )
    .slice(0, SPACE_TOMBSTONES_MAX);
}

export function bookOf(
  load: ParsedBook,
  o: { machineId: string; newSharedId(): string },
): { book: SpaceBook; filled: boolean } {
  let filled = false;
  const spaces = load.projects.map((space): StoredSpace => {
    if (space.sharedIds && space.stamp && typeof space.fresh === 'boolean') {
      const { sharedIds, stamp, fresh } = space;
      return { ...space, sharedIds, stamp, fresh };
    }
    filled = true;
    return {
      ...space,
      sharedIds: [o.newSharedId()],
      stamp: { n: 0, by: o.machineId },
      fresh: true,
    };
  });
  return { book: { spaces, tombstones: load.tombstones, peers: load.peers }, filled };
}

export function serializeProjects(book: SpaceBook): string {
  const { spaces: projects, tombstones, peers } = book;
  return JSON.stringify({ version: VERSION, projects, tombstones, peers });
}

export class ProjectStore {
  private state: SpaceBook;
  private listeners: (() => void)[] = [];

  constructor(
    initial: SpaceBook,
    private readonly options: { newId(): string; newSharedId(): string; machineId(): string },
  ) {
    this.state = structuredClone(initial);
  }

  list(): Project[] {
    return [...this.state.spaces]
      .sort(byOrder)
      .map(({ id, name, order, sharedIds, fresh, held }) => ({
        id,
        name,
        order,
        ...(!fresh ? { sharedIds: [...sharedIds] } : {}),
        ...(held ? { held: { ...held } } : {}),
      }));
  }

  book(): SpaceBook {
    return structuredClone(this.state);
  }

  has(id: string): boolean {
    return this.state.spaces.some((p) => p.id === id);
  }

  onChange(cb: () => void): { dispose(): void } {
    this.listeners.push(cb);
    return { dispose: () => (this.listeners = this.listeners.filter((l) => l !== cb)) };
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  replaceBook(book: SpaceBook): void {
    this.state = structuredClone(book);
    this.emit();
  }

  create(name: unknown): Project | null {
    const clean = normalizeProjectName(name);
    if (clean === null) return null;
    const order = this.state.spaces.reduce((m, p) => Math.max(m, p.order), -1) + 1;
    const project = { id: this.options.newId(), name: clean, order };
    this.state.spaces.push({
      ...project,
      sharedIds: [this.options.newSharedId()],
      fresh: true,
      stamp: nextStamp(this.state, this.options.machineId()),
    });
    this.emit();
    return { ...project };
  }

  rename(id: unknown, name: unknown): boolean {
    const clean = normalizeProjectName(name);
    const p = this.state.spaces.find((x) => x.id === id);
    if (!p || clean === null || p.name === clean) return false;
    p.name = clean;
    p.stamp = nextStamp(this.state, this.options.machineId());
    this.emit();
    return true;
  }

  delete(id: unknown): boolean {
    const i = this.state.spaces.findIndex((p) => p.id === id);
    if (i < 0) return false;
    const space = this.state.spaces[i];
    const stamp = nextStamp(this.state, this.options.machineId());
    this.state.spaces.splice(i, 1);
    this.state.tombstones = capTombstones([
      ...this.state.tombstones.filter(
        (tombstone) =>
          !(
            tombstone.ids.length === space.sharedIds.length &&
            tombstone.ids.every((sharedId, index) => sharedId === space.sharedIds[index])
          ),
      ),
      { ids: space.sharedIds, stamp },
    ]);
    this.renumber(this.list().map((p) => p.id));
    this.emit();
    return true;
  }

  reorder(ids: unknown): boolean {
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) return false;
    const before = this.list().map((p) => p.id);
    const known = new Set(before);
    const next = [...new Set(ids.filter((x) => known.has(x)))];
    for (const id of before) if (!next.includes(id)) next.push(id);
    const changed = this.renumber(next);
    if (changed) this.emit();
    return true;
  }

  private renumber(ids: readonly string[]): boolean {
    let changed = false;
    for (const p of this.state.spaces) {
      const order = ids.indexOf(p.id);
      if (p.order !== order) {
        p.order = order;
        changed = true;
      }
    }
    return changed;
  }
}
