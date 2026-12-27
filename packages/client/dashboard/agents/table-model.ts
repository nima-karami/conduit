import type { Directory, SessionEntry } from '@conduit/protocol/network/directory';
import { cliName } from '../../new-session/new-session-strings';
import { compareCells, type TableSort, type TableView } from '../table/table-view';
import {
  type AgentQuery,
  type AgentRow,
  type Item,
  isFiltering,
  matcher,
  names,
  programOf,
  type Rank,
  readItems,
  rowOf,
  type Space,
  STATE_ORDER,
  treeRows,
} from './agent-tree';
import { AGENTS_STR } from './agents-strings';

/** In the order they stand. The first is the agent itself. */
export const COLUMNS = ['name', 'space', 'lead', 'machine', 'person', 'program', 'active'] as const;
export type ColumnId = (typeof COLUMNS)[number];
export const GROUPINGS = [
  'none',
  'space',
  'lead',
  'machine',
  'person',
  'state',
  'program',
] as const;
export type GroupId = (typeof GROUPINGS)[number];

export interface TableRow extends AgentRow {
  readonly space: Space | null;
  /** The agent that opened it, whether or not the list shows that one. */
  readonly lead: { readonly title: string; readonly harness: string } | null;
  /** Empty when the directory doesn't say who. */
  readonly person: string;
  readonly program: string;
  /** How far in the name stands. The first helpers stand under their lead, not inside it. */
  readonly indent: number;
}
export interface AgentTableGroup {
  readonly id: string;
  /** Null when the table isn't grouped. */
  readonly label: string | null;
  /** Set for a group that is a space. */
  readonly space: Space | null;
  readonly rows: readonly TableRow[];
}

export function readPeople(directory: Directory) {
  const people = new Map(directory.people.map((person) => [person.id, person.name]));
  return (id: string | null) =>
    id === directory.me ? AGENTS_STR.you : (id && people.get(id)) || '';
}

/** The opener, however far up, among all the reader's agents. A circle ends where it started. */
function chainOf(item: Item, all: ReadonlyMap<string, Item>): Item[] {
  const chain: Item[] = [];
  const seen = new Set([item.key]);
  let key = item.opener;
  while (key !== null && !seen.has(key)) {
    seen.add(key);
    const above = all.get(key);
    if (!above) break;
    chain.push(above);
    key = above.opener;
  }
  return chain;
}

function comparer(
  { column, reversed }: TableSort<ColumnId>,
  text: (item: Item, column: ColumnId) => string,
) {
  const way = reversed ? -1 : 1;
  return (a: Rank, b: Rank) => {
    let order = 0;
    if (column === 'active') {
      // Whoever needs you comes first, whichever way the times run.
      order = Number(b.waiting) - Number(a.waiting) || (b.at - a.at) * way;
    } else {
      order = compareCells(text(a.item, column), text(b.item, column)) * way;
    }
    return order || b.at - a.at || names.compare(a.item.session.title, b.item.session.title);
  };
}

/** The agents of the page as the table groups and sorts them. `only` keeps to one space. */
export function tableGroups(
  directory: Directory,
  query: AgentQuery,
  { sort, group }: Pick<TableView<ColumnId, GroupId>, 'sort' | 'group'>,
  now: number,
  only: string | null = null,
): AgentTableGroup[] {
  const all = new Map(readItems(directory, now).map((item) => [item.key, item]));
  const person = readPeople(directory);
  const leadOf = (item: Item) =>
    item.opener === null || item.opener === item.key ? undefined : all.get(item.opener);
  const program = (item: Item) => cliName(programOf(item.session.harness));
  const compare = comparer(sort, (item, column) => {
    if (column === 'name') return item.session.title;
    if (column === 'space') return item.space?.name ?? '';
    if (column === 'lead') return leadOf(item)?.session.title ?? '';
    if (column === 'machine') return item.machine.name;
    if (column === 'person') return person(item.owner);
    return program(item);
  });
  const matches = matcher(directory, query);
  const items = [...all.values()].filter(
    (item) => (only === null || item.space?.id === only) && matches(item),
  );
  const rows = (of: readonly Item[], placed: readonly AgentRow[]): TableRow[] => {
    const byKey = new Map(of.map((item) => [item.key, item]));
    return placed.map((row) => {
      const item = byKey.get(row.key) as Item;
      const lead = leadOf(item);
      return {
        ...row,
        space: item.space,
        lead: lead ? { title: lead.session.title, harness: lead.session.harness } : null,
        person: person(item.owner),
        program: program(item),
        indent: Math.max(0, row.depth - 1),
      };
    });
  };
  const sorted = [...items].sort((a, b) =>
    compare(
      { waiting: a.session.state === 'needs_you', at: a.session.lastActivity, item: a },
      { waiting: b.session.state === 'needs_you', at: b.session.lastActivity, item: b },
    ),
  );
  if (group === 'none') {
    if (sorted.length === 0) return [];
    return [
      {
        id: '',
        label: null,
        space: null,
        rows: rows(
          sorted,
          sorted.map((item) => rowOf(item)),
        ),
      },
    ];
  }

  const leads = new Set<string>();
  if (group === 'lead')
    for (const item of all.values()) {
      const top = chainOf(item, all).at(-1);
      if (top) leads.add(top.key);
    }
  /** What the item's group is told apart by, its heading, and where it stands: last when true. */
  const groupOf = (item: Item): { id: string; label: string; space?: Space; last?: boolean } => {
    if (group === 'space')
      return item.space
        ? { id: item.space.id, label: item.space.name, space: item.space }
        : { id: '', label: AGENTS_STR.noSpace, last: true };
    if (group === 'lead') {
      const top = chainOf(item, all).at(-1) ?? (leads.has(item.key) ? item : undefined);
      return top
        ? { id: top.key, label: top.session.title }
        : { id: '', label: AGENTS_STR.noLead, last: true };
    }
    if (group === 'machine')
      return { id: item.machine.id, label: item.machine.name || AGENTS_STR.otherMachine };
    if (group === 'person')
      return { id: item.owner ?? '', label: person(item.owner) || AGENTS_STR.someoneElse };
    if (group === 'program') return { id: program(item), label: program(item) };
    return { id: item.session.state, label: AGENTS_STR.states[item.session.state] };
  };

  const groups = new Map<string, ReturnType<typeof groupOf> & { items: Item[] }>();
  if (group === 'space' && !isFiltering(query))
    for (const space of directory.spaces)
      if (only === null || space.id === only)
        groups.set(space.id, { id: space.id, label: space.name, space, items: [] });
  for (const item of sorted) {
    const of = groupOf(item);
    const known = groups.get(of.id);
    if (known) known.items.push(item);
    else groups.set(of.id, { ...of, items: [item] });
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        Number(a.last ?? false) - Number(b.last ?? false) ||
        (group === 'state'
          ? STATE_ORDER.indexOf(a.id as SessionEntry['state']) -
            STATE_ORDER.indexOf(b.id as SessionEntry['state'])
          : names.compare(a.label, b.label)),
    )
    .map(({ id, label, space, items: members }) => ({
      id,
      label,
      space: space ?? null,
      // Under a lead the tree stays, and the lead itself is its only root.
      rows: rows(
        members,
        group === 'lead' && id !== ''
          ? treeRows(members, all, compare)
          : members.map((item) => rowOf(item)),
      ),
    }));
}
