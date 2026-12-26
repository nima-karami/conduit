import { normalizeProjectName } from './projects/project-name';
import type { Project } from './types';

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
/** The shape a saved space record or tombstone must have to be read back. */
export interface SpaceSyncBody {
  first: boolean;
  records: SpaceRecord[];
}
const SPACE_RECORDS_MAX = 500;
export const SPACE_TOMBSTONES_MAX = 1000,
  SPACE_ID_CHARS = 64;
const SPACE_IDS_MAX = 16;
// UTF-16 units, as normalizeProjectName counts.
const SPACE_NAME_UNITS = 80;
const control = /\p{Cc}/u;

/** The name a space has in the Cloud: NFC, no controls, collapsed spaces and at most 80 units without splitting a pair. */
export function wireName(name: string): string {
  const collapsed = name
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\p{Cc}/gu, '');
  const bounded = collapsed.slice(0, SPACE_NAME_UNITS).replace(/[\uD800-\uDBFF]$/u, '');
  return normalizeProjectName(bounded) ?? 'Untitled project';
}

function clockOf(book: SpaceBook): number {
  return [...book.spaces, ...book.tombstones].reduce(
    (clock, { stamp }) => Math.max(clock, stamp.n),
    0,
  );
}

export function nextStamp(book: SpaceBook, by: string): SpaceStamp {
  return { n: clockOf(book) + 1, by };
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
