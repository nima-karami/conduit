import type { Role } from '@conduit/protocol/network/access';
import type { ActivityEntry } from '@conduit/protocol/network/cloud-api';
import type { Directory } from '@conduit/protocol/network/directory';
import { compareCells, type TableView } from '../table/table-view';
import { describe, kindOf } from './activity-text';
import { ACTIVITY_STR as STR } from './people-strings';

export const ACTIVITY_COLUMNS = ['person', 'what', 'kind', 'when'] as const;
export type ActivityColumn = (typeof ACTIVITY_COLUMNS)[number];
export const ACTIVITY_GROUPS = ['none', 'day', 'person', 'kind'] as const;
export type ActivityGroup = (typeof ACTIVITY_GROUPS)[number];

export interface ActivityRow {
  readonly key: string;
  readonly parent: null;
  readonly depth: 0;
  readonly at: number;
  /** Empty when the entry names nobody. */
  readonly person: string;
  readonly who: string;
  readonly did: string;
  readonly kind: string;
}

export const activityRows = (
  entries: readonly ActivityEntry[],
  directory: Directory,
  roles: readonly Role[],
): ActivityRow[] =>
  entries.map((entry) => ({
    key: entry.id,
    parent: null,
    depth: 0,
    at: entry.at,
    person: entry.who ?? '',
    ...describe(entry, directory, roles),
    kind: STR.kinds[kindOf(entry)],
  }));

/** By the calendar of this device. */
function dayOf(at: number, now: number): keyof typeof STR.days {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return 'today';
  start.setDate(start.getDate() - 1);
  return at >= start.getTime() ? 'yesterday' : 'earlier';
}

export function activityGroups(
  rows: readonly ActivityRow[],
  { sort, group }: Pick<TableView<ActivityColumn, ActivityGroup>, 'sort' | 'group'>,
  now: number,
) {
  const way = sort.reversed ? -1 : 1;
  const compare = (a: ActivityRow, b: ActivityRow) => {
    if (sort.column === 'person') return compareCells(a.who, b.who);
    if (sort.column === 'what') return compareCells(a.did, b.did);
    if (sort.column === 'kind') return compareCells(a.kind, b.kind);
    return b.at - a.at;
  };
  const sorted = [...rows].sort((a, b) => compare(a, b) * way || b.at - a.at);
  if (group === 'none')
    return sorted.length ? [{ id: '', label: null, rows: sorted as readonly ActivityRow[] }] : [];
  const groupOf = (row: ActivityRow) => {
    if (group === 'day') return { id: dayOf(row.at, now), label: STR.days[dayOf(row.at, now)] };
    if (group === 'person') return { id: row.person, label: row.who };
    return { id: row.kind, label: row.kind };
  };
  const groups = new Map<string, { id: string; label: string; rows: ActivityRow[] }>();
  for (const row of sorted) {
    const { id, label } = groupOf(row);
    const known = groups.get(id);
    if (known) known.rows.push(row);
    else groups.set(id, { id, label, rows: [row] });
  }
  const days = Object.keys(STR.days);
  return [...groups.values()].sort((a, b) =>
    group === 'day' ? days.indexOf(a.id) - days.indexOf(b.id) : compareCells(a.label, b.label),
  );
}
