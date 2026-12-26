import type { Directory, Preferences, SessionEntry } from '@conduit/protocol/network/directory';
import { sessionMachine } from '../../sessions/session-machine';
import { AGENTS_STR } from './agents-strings';

export type SpaceView = Preferences['spaces'][string];
export type Space = Directory['spaces'][number];

/** `picked` holds the filter's values by group: person, machine, harness, network, state. */
export interface AgentQuery {
  readonly text: string;
  readonly picked: Readonly<Record<string, readonly string[]>>;
}
export interface AgentRow {
  readonly key: string;
  readonly session: SessionEntry;
  readonly machine: {
    id: string;
    /** Empty when the directory doesn't list it. */
    name: string;
    form: 'full' | 'lite';
    /** Null when the reader may use the agent but not see its machine. */
    online: boolean | null;
  };
  /** The machine's owner is the agent's person. */
  readonly owner: string | null;
  readonly depth: number;
  readonly parent: string | null;
  /** Other agents it is connected to that the tree doesn't show as its own. */
  readonly connected: number;
}
export interface AgentBlock {
  /** What its rows share. Names can repeat, so they don't tell blocks apart. */
  readonly id: string;
  readonly label: string | null;
  readonly rows: readonly AgentRow[];
}
export interface AgentGroup {
  /** Null for agents in no space the reader knows. */
  readonly space: Space | null;
  readonly blocks: readonly AgentBlock[];
  readonly count: number;
}

/** An engine calls a program it found itself `cli:<name>`. */
export const programOf = (harness: string) => harness.replace(/^cli:/, '');

export const DEFAULT_VIEW: SpaceView = { sort: 'recent', group: 'lead' };
export const NO_QUERY: AgentQuery = { text: '', picked: {} };
/** Network core §12: messages count as a connection for a day after the last one. */
const MESSAGES_COUNT_MS = 24 * 60 * 60 * 1000;
export const STATE_ORDER = Object.keys({
  needs_you: 0,
  working: 0,
  starting: 0,
  checking: 0,
  idle: 0,
  ended: 0,
} satisfies Record<SessionEntry['state'], 0>);

export const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** A session's id is unique only beside its machine. */
export const sessionKey = (at: { machine: string; session: string }) =>
  JSON.stringify([at.machine, at.session]);

export const isFiltering = ({ text, picked }: AgentQuery) =>
  text.trim() !== '' || Object.values(picked).some((values) => values.length > 0);

export type Item = Omit<AgentRow, 'depth' | 'parent'> & {
  opener: string | null;
  space: Space | null;
};

function connectionCounts(directory: Directory, now: number): Map<string, number> {
  const opener = new Map(
    directory.sessions.map((entry) => [
      sessionKey(entry),
      entry.openedBy && sessionKey(entry.openedBy),
    ]),
  );
  const others = new Map<string, Set<string>>();
  for (const { kind, from, to, state, lastActivity } of directory.connections) {
    if (state !== 'active') continue;
    if (kind === 'messages' && now - lastActivity > MESSAGES_COUNT_MS) continue;
    const a = sessionKey(from);
    const b = sessionKey(to);
    if (a === b || opener.get(a) === b || opener.get(b) === a) continue;
    const known = others.get(a);
    if (known) known.add(b);
    else others.set(a, new Set([b]));
  }
  return new Map([...others].map(([key, set]) => [key, set.size]));
}

export function readItems(directory: Directory, now: number): Item[] {
  const spaces = new Map(directory.spaces.map((space) => [space.id, space]));
  const machines = new Map(directory.machines.map((machine) => [machine.id, machine]));
  const connected = connectionCounts(directory, now);
  return directory.sessions.map((session) => {
    const machine = machines.get(session.machine);
    const { name, form, online } = sessionMachine(machine, session);
    const key = sessionKey(session);
    return {
      key,
      session,
      machine: {
        id: session.machine,
        name: name ?? '',
        form: form ?? 'full',
        online: online ?? null,
      },
      owner: machine?.owner ?? null,
      opener: session.openedBy && sessionKey(session.openedBy),
      space: (session.space && spaces.get(session.space)) || null,
      connected: connected.get(key) ?? 0,
    };
  });
}

export function matcher(directory: Directory, { text, picked }: AgentQuery) {
  const words = text.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const people = new Map(directory.people.map((person) => [person.id, person.name]));
  const sets = Object.entries(picked)
    .filter(([, values]) => values.length > 0)
    .map(([group, values]) => [group, new Set(values)] as const);
  const readValue: Record<string, (item: Item) => string | null> = {
    person: (item) => item.owner,
    machine: (item) => item.machine.id,
    network: (item) => item.space?.network ?? null,
    state: (item) => item.session.state,
    harness: (item) => programOf(item.session.harness),
  };
  return (item: Item) => {
    for (const [group, values] of sets) {
      const value = readValue[group];
      // The Library's own filter says nothing about agents.
      if (value && !values.has(value(item) ?? '')) return false;
    }
    if (words.length === 0) return true;
    const about = [
      item.session.title,
      item.machine.name,
      item.session.harness,
      (item.owner && people.get(item.owner)) ?? '',
    ]
      .join('\n')
      .toLocaleLowerCase();
    return words.every((word) => about.includes(word));
  };
}

/** Where an agent stands: `waiting` and `at` also count its helpers', in a tree. */
export type Rank = { waiting: boolean; at: number; item: Item };
const rankOf = (item: Item): Rank => ({
  waiting: item.session.state === 'needs_you',
  at: item.session.lastActivity,
  item,
});
function comparer(sort: SpaceView['sort']) {
  return (a: Rank, b: Rank) => {
    const waiting = sort === 'needs-you' ? Number(b.waiting) - Number(a.waiting) : 0;
    const recent = sort === 'name' ? 0 : b.at - a.at;
    return waiting || recent || names.compare(a.item.session.title, b.item.session.title);
  };
}

/** Helpers stay with their lead, and a lead stands where the most pressing of its helpers would. */
export function treeRows(
  items: readonly Item[],
  all: ReadonlyMap<string, Item>,
  compare: (a: Rank, b: Rank) => number,
) {
  const shown = new Set(items.map((item) => item.key));
  const leadOf = (item: Item): string | null => {
    const seen = new Set([item.key]);
    let key = item.opener;
    while (key !== null && !seen.has(key)) {
      if (shown.has(key)) return key;
      seen.add(key);
      key = all.get(key)?.opener ?? null;
    }
    return null;
  };
  const children = new Map<string | null, Item[]>();
  for (const item of items) {
    const lead = leadOf(item);
    const siblings = children.get(lead);
    if (siblings) siblings.push(item);
    else children.set(lead, [item]);
  }

  const rows: AgentRow[] = [];
  const placed = new Set<string>();
  const ranked = (parent: string | null) =>
    (children.get(parent) ?? [])
      .filter((item) => !placed.has(item.key))
      .map((item) => ({ item, rank: rankBelow(item) }))
      .sort((a, b) => compare(a.rank, b.rank));
  const ranks = new Map<string, Rank>();
  function rankBelow(item: Item): Rank {
    const known = ranks.get(item.key);
    if (known) return known;
    const own = rankOf(item);
    ranks.set(item.key, own);
    const below = (children.get(item.key) ?? []).map(rankBelow);
    const total: Rank = {
      item,
      waiting: own.waiting || below.some((rank) => rank.waiting),
      at: Math.max(own.at, ...below.map((rank) => rank.at)),
    };
    ranks.set(item.key, total);
    return total;
  }
  function place(item: Item, depth: number, parent: string | null) {
    placed.add(item.key);
    rows.push(rowOf(item, depth, parent));
    for (const child of ranked(item.key)) place(child.item, depth + 1, item.key);
  }
  for (const { item } of ranked(null)) place(item, 0, null);
  // Openers that go round in a circle have no first one, so whichever comes first starts it.
  for (const item of items) if (!placed.has(item.key)) place(item, 0, null);
  return rows;
}

export function rowOf(
  { key, session, machine, owner, connected }: Item,
  depth = 0,
  parent = null as string | null,
): AgentRow {
  return { key, session, machine, owner, connected, depth, parent };
}

function blocksOf(
  items: readonly Item[],
  all: ReadonlyMap<string, Item>,
  { sort, group }: SpaceView,
  people: ReadonlyMap<string, string>,
): AgentBlock[] {
  if (items.length === 0) return [];
  if (group === 'lead')
    return [{ id: '', label: null, rows: treeRows(items, all, comparer(sort)) }];
  const compare = comparer(sort);
  const sorted = [...items].sort((a, b) => compare(rankOf(a), rankOf(b)));
  if (group === 'none') return [{ id: '', label: null, rows: sorted.map((item) => rowOf(item)) }];

  const label = (item: Item) =>
    group === 'machine'
      ? item.machine.name || AGENTS_STR.otherMachine
      : group === 'person'
        ? (item.owner && people.get(item.owner)) || AGENTS_STR.someoneElse
        : AGENTS_STR.states[item.session.state];
  const value = (item: Item) =>
    group === 'machine' ? item.machine.id : group === 'person' ? item.owner : item.session.state;
  const blocks = new Map<string | null, { label: string; rows: AgentRow[] }>();
  for (const item of sorted) {
    const key = value(item);
    const block = blocks.get(key);
    if (block) block.rows.push(rowOf(item));
    else blocks.set(key, { label: label(item), rows: [rowOf(item)] });
  }
  const order = (one: AgentBlock, two: AgentBlock) =>
    group === 'state'
      ? STATE_ORDER.indexOf(one.id) - STATE_ORDER.indexOf(two.id)
      : names.compare(one.label ?? '', two.label ?? '');
  return [...blocks].map(([id, block]) => ({ id: id ?? '', ...block })).sort(order);
}

/** Every matching agent in one list, whatever its space. */
export function agentRows(
  directory: Directory,
  query: AgentQuery,
  sort: SpaceView['sort'],
  now: number,
): AgentRow[] {
  const matches = matcher(directory, query);
  const compare = comparer(sort);
  return readItems(directory, now)
    .filter(matches)
    .sort((a, b) => compare(rankOf(a), rankOf(b)))
    .map((item) => rowOf(item));
}

export function agentGroups(
  directory: Directory,
  query: AgentQuery,
  view: (space: string | null) => SpaceView,
  now: number,
): AgentGroup[] {
  const all = new Map(readItems(directory, now).map((item) => [item.key, item]));
  const people = new Map(directory.people.map((person) => [person.id, person.name]));
  const matches = matcher(directory, query);
  const bySpace = new Map<string | null, { space: Space | null; items: Item[] }>();
  for (const space of directory.spaces)
    if (!bySpace.has(space.id)) bySpace.set(space.id, { space, items: [] });
  bySpace.set(null, { space: null, items: [] });
  for (const item of all.values())
    if (matches(item)) bySpace.get(item.space?.id ?? null)?.items.push(item);

  const filtering = isFiltering(query);
  return [...bySpace.values()]
    .filter(({ space, items }) => items.length > 0 || (space !== null && !filtering))
    .map(({ space, items }) => ({
      space,
      count: items.length,
      blocks: blocksOf(items, all, view(space?.id ?? null), people),
    }));
}
