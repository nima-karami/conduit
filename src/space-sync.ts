import { normalizeProjectName } from './project-name.js';
import type { Project } from './types.js';

export interface SpaceStamp {
  n: number;
  by: string;
}
export interface SpaceRecord {
  ids: string[];
  name: string;
  stamp: SpaceStamp;
  deleted: boolean;
  fresh: boolean;
}
export interface StoredSpace extends Project {
  sharedIds: string[];
  stamp: SpaceStamp;
  fresh: boolean;
  held?: { by: string };
}
export interface SpaceTombstone {
  ids: string[];
  stamp: SpaceStamp;
}
export interface SpaceBook {
  spaces: StoredSpace[];
  tombstones: SpaceTombstone[];
  peers: string[];
}
/** The body of a `space.sync` frame. `first`: the sender hasn't merged a frame from you yet. */
export interface SpaceSyncBody {
  first: boolean;
  records: SpaceRecord[];
}
export const SPACE_RECORDS_MAX = 500,
  SPACE_TOMBSTONES_MAX = 1000,
  SPACE_IDS_MAX = 16,
  SPACE_ID_CHARS = 64,
  SPACE_STAMP_JUMP_MAX = 1_000_000;
// UTF-16 units, as normalizeProjectName counts.
export const SPACE_NAME_UNITS = 80;
export type SpaceChange = {
  kind: 'added' | 'renamed' | 'deleted' | 'matched' | 'held';
  localId: string;
  name: string;
};
export interface MergeResult {
  book: SpaceBook;
  changes: SpaceChange[];
  refused: { name: string; reason: 'stamp' | 'name' | 'capacity' }[];
}
export interface MergeOptions {
  newLocalId(): string;
  mustKeep(localId: string): boolean;
  hash(s: string): string;
}

export interface SpacePort {
  frame(peer: string): SpaceSyncBody | null;
  apply(
    from: string,
    f: SpaceSyncBody,
  ): Promise<{ ok: true; changes: SpaceChange[]; refused: MergeResult['refused'] } | { ok: false }>;
  sharedOf(localId: string): { sharedId: string; name: string } | null;
  localOf(sharedId: string): string | null;
  onChange(cb: () => void): () => void;
}

const control = /\p{Cc}/u;

/** The name on a link: NFC, no controls, collapsed spaces and at most 80 units without splitting a pair. */
export function wireName(name: string): string {
  const collapsed = name
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\p{Cc}/gu, '');
  const bounded = collapsed.slice(0, SPACE_NAME_UNITS).replace(/[\uD800-\uDBFF]$/u, '');
  return normalizeProjectName(bounded) ?? 'Untitled project';
}

export function clockOf(book: SpaceBook): number {
  return [...book.spaces, ...book.tombstones].reduce(
    (clock, { stamp }) => Math.max(clock, stamp.n),
    0,
  );
}

export function nextStamp(book: SpaceBook, by: string): SpaceStamp {
  return { n: clockOf(book) + 1, by };
}

export function recordsOf(book: SpaceBook): SpaceRecord[] {
  const live = book.spaces
    .filter((space) => !space.held)
    .sort((a, b) => a.order - b.order)
    .slice(0, SPACE_RECORDS_MAX)
    .map((space) => ({
      ids: space.sharedIds,
      name: wireName(space.name),
      stamp: space.stamp,
      deleted: false,
      fresh: space.fresh,
    }));
  return [
    ...live,
    ...book.tombstones.map((tombstone) => ({
      ...tombstone,
      name: '',
      deleted: true,
      fresh: false,
    })),
  ];
}

export function spaceDigest(records: readonly SpaceRecord[]): string {
  return JSON.stringify(
    records
      .map(({ ids, name, stamp, deleted }) =>
        JSON.stringify([[...ids].sort(), name, stamp.n, stamp.by, deleted]),
      )
      .sort(),
  );
}

function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

function boundedString(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= limit && !control.test(value)
  );
}

function isStamp(value: unknown): value is SpaceStamp {
  return (
    exactObject(value, ['n', 'by']) &&
    typeof value.n === 'number' &&
    Number.isSafeInteger(value.n) &&
    value.n >= 0 &&
    boundedString(value.by, SPACE_ID_CHARS)
  );
}

function isRecord(value: unknown): value is SpaceRecord {
  if (!exactObject(value, ['ids', 'name', 'stamp', 'deleted', 'fresh'])) return false;
  const { ids, name, stamp, deleted, fresh } = value;
  return (
    Array.isArray(ids) &&
    ids.length >= 1 &&
    ids.length <= SPACE_IDS_MAX &&
    new Set(ids).size === ids.length &&
    [...ids].every((id) => boundedString(id, SPACE_ID_CHARS)) &&
    isStamp(stamp) &&
    typeof deleted === 'boolean' &&
    typeof fresh === 'boolean' &&
    (deleted ? name === '' && !fresh : boundedString(name, SPACE_NAME_UNITS))
  );
}

export function isSpaceSyncBody(v: unknown): v is SpaceSyncBody {
  if (
    !exactObject(v, ['first', 'records']) ||
    typeof v.first !== 'boolean' ||
    !Array.isArray(v.records) ||
    v.records.length > SPACE_RECORDS_MAX + SPACE_TOMBSTONES_MAX
  )
    return false;
  let live = 0;
  let deleted = 0;
  for (const record of v.records) {
    if (!isRecord(record)) return false;
    if (record.deleted) deleted++;
    else live++;
  }
  return live <= SPACE_RECORDS_MAX && deleted <= SPACE_TOMBSTONES_MAX;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareStamp(a: SpaceStamp, b: SpaceStamp): number {
  return a.n - b.n || compareText(a.by, b.by);
}

function sharesId(a: readonly string[], b: readonly string[]): boolean {
  return a.some((id) => b.includes(id));
}

function covers(tombstone: SpaceTombstone, ids: readonly string[], stamp: SpaceStamp): boolean {
  return compareStamp(tombstone.stamp, stamp) > 0 && ids.every((id) => tombstone.ids.includes(id));
}

function unionIds(ids: readonly string[], others: readonly string[]): string[] {
  return [...new Set([...ids, ...others])].sort().slice(0, SPACE_IDS_MAX);
}

function compareRecord(a: SpaceRecord, b: SpaceRecord): number {
  return compareStamp(a.stamp, b.stamp) || compareText(wireName(a.name), wireName(b.name));
}

function groupLive(records: SpaceRecord[], spaces: StoredSpace[]): SpaceRecord[] {
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    const next = parent.get(id);
    if (next === undefined || next === id) return id;
    const key = root(next);
    parent.set(id, key);
    return key;
  };
  const connect = ([first, ...rest]: string[]) => {
    if (first === undefined) return;
    const key = root(first);
    for (const id of rest) parent.set(root(id), key);
  };
  for (const record of records) connect(record.ids);
  for (const space of spaces) connect(space.sharedIds);

  const groups = new Map<string, { winner: SpaceRecord; ids: Set<string>; fresh: boolean }>();
  for (const record of records) {
    const [first] = record.ids;
    if (first === undefined) continue;
    const key = root(first);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { winner: record, ids: new Set(record.ids), fresh: record.fresh });
      continue;
    }
    for (const id of record.ids) group.ids.add(id);
    if (compareRecord(record, group.winner) > 0) group.winner = record;
    group.fresh ||= record.fresh;
  }
  return [...groups.values()].map(({ winner, ids, fresh }) => ({
    ...winner,
    ids: [...ids].sort(),
    fresh,
  }));
}

function settle(book: SpaceBook, options: MergeOptions, changes: SpaceChange[]): void {
  for (const space of [...book.spaces]) {
    const covering = book.tombstones.filter((tombstone) =>
      covers(tombstone, space.sharedIds, space.stamp),
    );
    const winner = covering.reduce<SpaceTombstone | undefined>(
      (highest, entry) =>
        !highest || compareStamp(entry.stamp, highest.stamp) > 0 ? entry : highest,
      undefined,
    );
    if (winner) {
      if (!options.mustKeep(space.id)) {
        book.spaces = book.spaces.filter((candidate) => candidate.id !== space.id);
        changes.push({ kind: 'deleted', localId: space.id, name: space.name });
      } else if (space.held?.by !== winner.stamp.by) {
        space.held = { by: winner.stamp.by };
        changes.push({ kind: 'held', localId: space.id, name: space.name });
      }
    }
  }
  // A peer cannot restore a tombstone trimmed using a space it never sees.
  const sent = book.spaces.filter((space) => !space.held).slice(0, SPACE_RECORDS_MAX);
  const advertisedIds = new Set(sent.flatMap((space) => space.sharedIds));
  const distinct = new Map<string, SpaceTombstone>();
  for (const tombstone of book.tombstones) {
    tombstone.ids = tombstone.ids.filter((id) => !advertisedIds.has(id));
    if (!tombstone.ids.length) continue;
    const key = tombstone.ids.join('\n');
    const previous = distinct.get(key);
    if (!previous || compareStamp(tombstone.stamp, previous.stamp) > 0)
      distinct.set(key, tombstone);
  }
  book.tombstones = [...distinct.values()];
}

function combine(
  space: StoredSpace,
  record: SpaceRecord,
  changes: SpaceChange[],
  matched: boolean,
): void {
  const previousName = space.name;
  const winner =
    compareStamp(record.stamp, space.stamp) ||
    compareText(wireName(record.name), wireName(space.name));
  if (winner > 0) {
    space.name = record.name;
    space.stamp = record.stamp;
  }
  space.sharedIds = unionIds(space.sharedIds, record.ids);
  space.fresh = false;
  delete space.held;
  if (matched) changes.push({ kind: 'matched', localId: space.id, name: space.name });
  if (space.name !== previousName)
    changes.push({ kind: 'renamed', localId: space.id, name: space.name });
}

export function mergeSpaces(
  book: SpaceBook,
  from: string,
  frame: SpaceSyncBody,
  o: MergeOptions,
): MergeResult {
  const first = frame.first || !book.peers.includes(from);
  const next: SpaceBook = {
    spaces: book.spaces.map((space) => ({ ...space })).sort((a, b) => a.order - b.order),
    tombstones: book.tombstones.map((tombstone) => ({
      ...tombstone,
      ids: [...tombstone.ids].sort(),
    })),
    peers: [...new Set([...book.peers, from])],
  };
  const changes: SpaceChange[] = [];
  const refused: MergeResult['refused'] = [];
  const incoming: SpaceTombstone[] = [];
  const live: SpaceRecord[] = [];
  const clock = clockOf(book);
  for (const record of frame.records) {
    if (
      record.stamp.n - clock > SPACE_STAMP_JUMP_MAX ||
      record.stamp.n >= Number.MAX_SAFE_INTEGER - SPACE_STAMP_JUMP_MAX
    ) {
      refused.push({ name: record.name, reason: 'stamp' });
    } else if (record.deleted) {
      incoming.push({ ids: [...record.ids].sort(), stamp: record.stamp });
    } else {
      const name = normalizeProjectName(record.name);
      if (name === null) refused.push({ name: record.name, reason: 'name' });
      else live.push({ ...record, name: wireName(name) });
    }
  }

  const touched = new Set<string>();
  const pending: SpaceRecord[] = [];
  const hitById = (record: SpaceRecord, knownDeletes: SpaceTombstone[]): boolean => {
    const hits = next.spaces.filter(
      (space) =>
        sharesId(space.sharedIds, record.ids) &&
        (!space.held ||
          !knownDeletes.some((tombstone) => covers(tombstone, record.ids, record.stamp))),
    );
    const [winner, ...split] = hits;
    if (!winner) return false;
    const ids = [...new Set([...record.ids, ...hits.flatMap((space) => space.sharedIds)])].sort();
    combine(winner, { ...record, ids }, changes, false);
    for (const [i, space] of split.entries()) {
      const key = ids.join('\n');
      const sharedId = o.hash(i === 0 ? key : `${key}\n${i}`);
      if (!boundedString(sharedId, SPACE_ID_CHARS)) throw new Error('Invalid space split hash');
      space.sharedIds = [sharedId];
      space.fresh = false;
    }
    for (const hit of hits) touched.add(hit.id);
    return true;
  };
  const knownDeletes = [...next.tombstones, ...incoming];
  for (const record of groupLive(live, next.spaces)) {
    if (!hitById(record, knownDeletes)) pending.push(record);
  }

  for (const tombstone of incoming) {
    const previous = next.tombstones.find(
      (entry) =>
        entry.ids.length === tombstone.ids.length &&
        entry.ids.every((id, i) => id === tombstone.ids[i]),
    );
    if (!previous) next.tombstones.push({ ...tombstone });
    else if (compareStamp(tombstone.stamp, previous.stamp) > 0) previous.stamp = tombstone.stamp;
  }
  settle(next, o, changes);

  let order = book.spaces.reduce((highest, space) => Math.max(highest, space.order), -1);
  let capacityReported = false;
  for (const record of pending) {
    if (next.tombstones.some((tombstone) => covers(tombstone, record.ids, record.stamp))) continue;
    // A split can assign an ID that an earlier record already advertised.
    if (hitById(record, next.tombstones)) continue;
    const name = wireName(record.name).toLowerCase();
    const match = next.spaces.find(
      (space) =>
        !space.held &&
        !touched.has(space.id) &&
        (first || record.fresh || space.fresh) &&
        wireName(space.name).toLowerCase() === name &&
        !incoming.some((tombstone) => sharesId(tombstone.ids, space.sharedIds)),
    );
    if (match) {
      combine(match, record, changes, true);
      touched.add(match.id);
    } else if (next.spaces.length < SPACE_RECORDS_MAX) {
      const id = o.newLocalId();
      next.spaces.push({
        id,
        order: ++order,
        name: record.name,
        sharedIds: record.ids.slice(0, SPACE_IDS_MAX),
        stamp: record.stamp,
        fresh: false,
      });
      touched.add(id);
      changes.push({ kind: 'added', localId: id, name: record.name });
    } else if (!capacityReported) {
      refused.push({ name: record.name, reason: 'capacity' });
      capacityReported = true;
    }
  }
  settle(next, o, changes);
  if (next.tombstones.length > SPACE_TOMBSTONES_MAX) {
    next.tombstones.sort(
      (a, b) => compareStamp(b.stamp, a.stamp) || compareText(a.ids.join('\n'), b.ids.join('\n')),
    );
    next.tombstones.length = SPACE_TOMBSTONES_MAX;
  }
  return { book: next, changes, refused };
}
