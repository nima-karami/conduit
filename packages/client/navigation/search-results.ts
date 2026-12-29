/** What the search lists for what was typed: the groups, their order and their rows. See
 *  docs/specs/2026-12-26-ui-polish-and-search.md §8. */

import { FIND_LIMITS, type FindHit } from '@conduit/workspace/contracts/find';
import { split } from '@conduit/workspace/contracts/machine-id';
import { fuzzyScore } from '@conduit/workspace/workbench/fuzzy';
import type { ReactNode } from 'react';
import type { SearchPaneToggles } from '../search/search-pane';
import type { PaletteBadgeTone } from './palette-state';
import { type ParsedSearch, SEARCH_KINDS, type SearchKind } from './search-signs';
import { SEARCH_STR } from './search-strings';
import type { FindAsk, Found } from './use-find';

export interface PaletteEntry {
  id: string;
  title: string;
  /** The title is a relative path (a quick-open file): rendered so its file name is cut last. */
  titleIsPath?: boolean;
  /** Said at the end of the row. */
  subtitle?: string;
  /** `Sessions` are agents, `Files` are files; anything else is a command. */
  group: string;
  icon?: ReactNode;
  // Human-readable key combo (e.g. "Ctrl + Shift + P"), shown right-aligned for
  // discoverability. Absent for commands with no bound shortcut.
  combo?: string;
  // One short tag at the end, such as a quick-open file's folder.
  badge?: string;
  badgeTone?: PaletteBadgeTone;
  /** Native tooltip on the badge — e.g. a quick-open folder tag's full path. */
  badgeTitle?: string;
  // The row's target is what the user is already looking at. Kept separate from the
  // keyboard cursor (`--active`), which is about this list rather than about the app.
  current?: boolean;
  // Alternate words a query can match by when the title itself doesn't. Never rendered —
  // purely for discoverability. Always ranked below any title match.
  keywords?: string[];
  /** An agent: the id this window knows it by. */
  session?: string;
  /** An agent: its machine, null for this computer. */
  machine?: string | null;
  lastActive?: number;
  run: () => void;
  /** Middle-click: open the row's target as a background tab, leaving the palette open so
   *  several can be queued (spec 2026-09-22-middle-click-new-tab D5). */
  runBackground?: () => void;
}

/**
 * Rank `source` against `term`: a title match always outranks a keyword-only match,
 * regardless of the keyword match's own score. Within each tier, higher fuzzyScore wins.
 */
export function rankEntries(source: PaletteEntry[], term: string): PaletteEntry[] {
  return source
    .map((i) => {
      const titleMatch = fuzzyScore(term, i.title);
      if (titleMatch) return { i, s: titleMatch.score, tier: 0 as const };
      const kwScore = (i.keywords ?? []).reduce<number | null>((best, k) => {
        const m = fuzzyScore(term, k);
        return m && (best === null || m.score > best) ? m.score : best;
      }, null);
      if (kwScore === null) return null;
      return { i, s: kwScore, tier: 1 as const };
    })
    .filter((r): r is { i: PaletteEntry; s: number; tier: 0 | 1 } => r !== null)
    .sort((a, b) => a.tier - b.tier || b.s - a.s)
    .map((r) => r.i);
}

export interface SearchMachine {
  /** Null is this computer. */
  id: string | null;
  name: string;
  online: boolean;
}

export type Glyph = 'agent' | 'file' | 'text' | 'terminal' | 'command' | 'machine' | 'none';

export const KINDS: Record<SearchKind, { label: string; glyph: Glyph }> = {
  '@': { label: SEARCH_STR.kinds.agents, glyph: 'agent' },
  '/': { label: SEARCH_STR.kinds.files, glyph: 'file' },
  '#': { label: SEARCH_STR.kinds.text, glyph: 'text' },
  $: { label: SEARCH_STR.kinds.terminals, glyph: 'terminal' },
  '>': { label: SEARCH_STR.kinds.commands, glyph: 'command' },
};

export type RowAct =
  | { do: 'run'; entry: PaletteEntry }
  | { do: 'type'; query: string }
  | { do: 'machine'; machine: string | null }
  | { do: 'found'; hit: FindHit }
  | { do: 'files' };

export interface SearchRow {
  id: string;
  act: RowAct;
  title: string;
  titleIsPath?: boolean;
  icon?: ReactNode;
  glyph?: Glyph;
  mono?: boolean;
  /** Where the engine found the term in the title. Without it the title is matched as typed. */
  at?: [number, number];
  end?: string;
  badge?: string;
  badgeTone?: PaletteBadgeTone;
  badgeTitle?: string;
  combo?: string;
  sign?: string;
  current?: boolean;
}

export interface SearchGroup {
  key: string;
  title?: string;
  offline?: boolean;
  rows: SearchRow[];
}

export interface SearchView {
  groups: SearchGroup[];
  noMatch: boolean;
  /** Lines that are not rows. */
  notes: string[];
}

export interface SearchInput {
  search: ParsedSearch;
  items: readonly PaletteEntry[];
  commandItems: readonly PaletteEntry[];
  recentItems: readonly PaletteEntry[];
  machines: readonly SearchMachine[];
  /** The open agent. */
  agent?: string;
  /** The one `~` means. Undefined: none is known yet. */
  machine: string | null | undefined;
  /** The machines are listed, to pick one. */
  picking: boolean;
  found: Pick<
    Found,
    | 'hits'
    | 'partial'
    | 'skipped'
    | 'complete'
    | 'invalid'
    | 'settled'
    | 'offline'
    | 'failed'
    | 'old'
  >;
  /** Ids of the commands last run from the bar, newest first. */
  used?: readonly string[];
}

/** `#` and `$` start at two characters. */
const needed = (kind: ParsedSearch['kind']) => (kind === '#' || kind === '$' ? 2 : 1);

/** What has to be asked of the machines. Null where the window has it already. */
export function findAsk(
  { local, kind, term: typed }: ParsedSearch,
  {
    agent,
    machine,
    machines,
    toggles,
  }: Pick<SearchInput, 'agent' | 'machine' | 'machines'> & { toggles: SearchPaneToggles },
): FindAsk | null {
  const term = typed.slice(0, FIND_LIMITS.term);
  if (term.length < needed(kind) || (local && machine === undefined)) return null;
  const online = (id: string | null) => machines.find((m) => m.id === id)?.online !== false;
  const one = () => (machine !== undefined && online(machine) ? [{ machine }] : []);
  if (kind === '#') {
    if (local) return { kind: 'text', term, ...toggles, targets: one() };
    if (!agent) return null;
    const open = split(agent);
    return {
      kind: 'text',
      term,
      ...toggles,
      targets: [{ machine: open.machine, session: open.id }],
    };
  }
  if (kind === '$') {
    const targets = local
      ? one()
      : machines.filter((m) => m.online).map((m) => ({ machine: m.id }));
    return { kind: 'terminal', term, matchCase: toggles.matchCase, targets };
  }
  return kind === '/' && local ? { kind: 'files', term, targets: one() } : null;
}

const FEW = 4;
const FEW_COMMANDS = 3;
const MANY = 50;
/** Every command is browsed behind `>`. */
const ALL_COMMANDS = 200;

const isAgent = (entry: PaletteEntry) => entry.group === 'Sessions' && !!entry.session;
const byLatest = (a: PaletteEntry, b: PaletteEntry) => (b.lastActive ?? 0) - (a.lastActive ?? 0);
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function searchResults(input: SearchInput): SearchView {
  const { search, items, commandItems, recentItems, machines, found, picking } = input;
  const { local, kind, term, typed } = search;
  const machineName = (id: string | null) => machines.find((m) => m.id === id)?.name ?? '';
  const groups: SearchGroup[] = [];
  const notes: string[] = [];
  const add = (key: string, rows: SearchRow[], title?: string) => {
    if (rows.length) groups.push({ key, rows, ...(title ? { title } : {}) });
  };

  const entryRow = (entry: PaletteEntry): SearchRow => ({
    id: entry.id,
    act: { do: 'run', entry },
    title: entry.title,
    titleIsPath: entry.titleIsPath,
    icon: entry.icon,
    mono: entry.group === 'Files',
    end:
      isAgent(entry) && machines.length > 1 ? machineName(entry.machine ?? null) : entry.subtitle,
    badge: entry.badge,
    badgeTone: entry.badgeTone,
    badgeTitle: entry.badgeTitle,
    combo: entry.combo,
    current: entry.current,
  });
  const signRow = (sign: SearchKind, query: string, shown: string = sign): SearchRow => ({
    id: `sign:${shown}`,
    act: { do: 'type', query },
    title: KINDS[sign].label,
    glyph: KINDS[sign].glyph,
    sign: shown,
  });
  /** The `~` row: the same words on one machine. */
  const machineRow = (query: string): SearchRow => ({
    id: 'sign:~',
    act: { do: 'type', query },
    title: (input.machine === undefined ? '' : machineName(input.machine)) || SEARCH_STR.oneMachine,
    glyph: 'machine',
    sign: '~',
  });
  const view = (noMatch = false): SearchView => ({ groups, noMatch, notes });

  if (picking) {
    add(
      'machines',
      machines.map((m) => ({
        id: `machine:${m.id}`,
        act: { do: 'machine', machine: m.id },
        title: m.name,
        glyph: 'machine',
        end: m.online ? undefined : SEARCH_STR.offline,
        current: m.id === input.machine,
      })),
      SEARCH_STR.machines,
    );
    return view();
  }

  const here = (entry: PaletteEntry) => !local || (entry.machine ?? null) === input.machine;
  const agents = items.filter((i) => isAgent(i) && here(i));
  const files = items.filter((i) => i.group === 'Files');
  const commands = [...commandItems, ...items.filter((i) => !isAgent(i) && i.group !== 'Files')];

  if (!local && !kind && !typed) {
    add('signs', [
      ...SEARCH_KINDS.map((sign) => signRow(sign, sign)),
      ...(machines.length ? [machineRow('~')] : []),
    ]);
    add('recent', [...recentItems, ...[...agents].sort(byLatest)].map(entryRow), SEARCH_STR.recent);
    return view();
  }
  if (local && !kind && !term) {
    add(
      'signs',
      SEARCH_KINDS.filter((sign) => sign !== '>').map((sign) =>
        signRow(sign, `~${sign}`, `~${sign}`),
      ),
    );
    return view();
  }
  // Files and text are looked for in the open agent's folders.
  if (!local && !input.agent && (kind === '/' || kind === '#')) {
    add('offer', [machineRow(`~${kind}${typed}`)]);
    return view();
  }

  /** A list that was cut says how many of it are shown. */
  const cut = (key: string, listed: PaletteEntry[], limit: number) => {
    add(key, listed.slice(0, limit).map(entryRow));
    if (listed.length > limit) notes.push(SEARCH_STR.shown(limit));
  };

  if (!kind) {
    add('agents', rankEntries(agents, term).slice(0, FEW).map(entryRow), SEARCH_STR.kinds.agents);
    // The files are the open agent's, so another machine has none of them.
    const open = input.agent ? split(input.agent).machine : null;
    if (!local || input.machine === open)
      add('files', rankEntries(files, term).slice(0, FEW).map(entryRow), SEARCH_STR.kinds.files);
    // Switching to an agent is its own row above.
    const own = commands.filter((c) => !c.id.startsWith('goto:'));
    const best = rankEntries(own, term).slice(0, FEW_COMMANDS);
    add('commands', best.map(entryRow), SEARCH_STR.kinds.commands);
  } else if (kind === '@') {
    const listed = term ? rankEntries(agents, term) : [...agents].sort(byLatest);
    cut('agents', listed, MANY);
  } else if (kind === '>') {
    cut(
      'commands',
      term ? rankEntries(commands, term) : latestUsed(commands, input.used ?? []),
      ALL_COMMANDS,
    );
  } else if (kind === '/' && !local) {
    const recent = recentItems.filter((i) => i.id.startsWith('recent:file:'));
    const listed = term ? rankEntries(files, term) : recent.length ? recent : files;
    cut('files', listed, MANY);
  }

  const asked = term.length >= needed(kind) && (kind === '#' || kind === '$' || kind === '/');
  const asksMachines = asked && (kind !== '/' || local);
  if (asksMachines) {
    addFound(input, groups, add);
    const count = found.hits.length;
    const shown = SEARCH_STR.shown(count);
    const open = kind === '#' && !local;
    if (found.partial && !count && found.settled) notes.push(SEARCH_STR.incomplete);
    else if (found.partial && count && !open) notes.push(shown);
    if (found.skipped && count) notes.push(SEARCH_STR.incomplete);
    for (const id of found.old) notes.push(SEARCH_STR.needsUpdate(machineName(id)));
    for (const id of found.failed) notes.push(SEARCH_STR.failed(machineName(id)));
    const more = found.partial && count > 0;
    if (open && (more || found.old.length))
      add('more', [
        {
          id: 'open-in-files',
          act: { do: 'files' },
          title: found.old.length ? SEARCH_STR.openInFiles : shown,
          end: found.old.length ? undefined : SEARCH_STR.openInFiles,
          glyph: 'none',
        },
      ]);
    // Every machine is asked for terminals; the others ask one.
    const away = new Set(found.offline);
    for (const m of machines)
      if (!m.online && (local ? m.id === input.machine : kind === '$')) away.add(m.id);
    for (const id of away)
      groups.push({ key: `offline:${id}`, title: machineName(id), offline: true, rows: [] });
  }

  // Said only when a machine searched all it had and found nothing, and none searched only part.
  const nothing =
    !asksMachines || (found.settled && found.complete && !found.partial && !found.invalid);
  const empty =
    !!term && term.length >= needed(kind) && nothing && !groups.some((g) => g.rows.length);
  if (empty)
    add(
      'elsewhere',
      SEARCH_KINDS.filter((sign) => sign !== '>' && (local || sign !== kind)).map((sign) =>
        signRow(sign, `${sign}${term}`),
      ),
    );
  return view(empty);
}

/** Without a term: the commands last run come first, the rest as they are listed otherwise. */
function latestUsed(commands: PaletteEntry[], used: readonly string[]): PaletteEntry[] {
  const place = (entry: PaletteEntry) => {
    const at = used.indexOf(entry.id);
    return at < 0 ? used.length : at;
  };
  return rankEntries(commands, '').sort((a, b) => place(a) - place(b));
}

/** Names a hit among all of a search, so that its row stays itself while others come and go. */
function hitKey(hit: FindHit): string {
  if (hit.kind === 'terminal') return `terminal:${hit.session}:${hit.sameBelow}:${hit.text}`;
  return hit.kind === 'text' ? `text:${hit.path}:${hit.line}:${hit.column}` : `files:${hit.path}`;
}

/** The hits of the machines: file names best first, lines in the order they came. */
function addFound(
  { found, items, machines, agent: openAgent }: SearchInput,
  groups: SearchGroup[],
  add: (key: string, rows: SearchRow[], title?: string) => void,
): void {
  interface Group {
    title: string;
    path?: string;
    machine: string | null;
    rows: SearchRow[];
  }
  const byKey = new Map<string, Group>();
  const into = (key: string, of: Omit<Group, 'rows'>, row: SearchRow) => {
    const group = byKey.get(key) ?? { ...of, rows: [] };
    group.rows.push(row);
    byKey.set(key, group);
  };
  const files: { score: number; row: SearchRow }[] = [];
  const seen = new Map<string, number>();
  for (const hit of found.hits) {
    const key = hitKey(hit);
    // A machine may send one hit twice, and two rows must not share an id.
    const twins = seen.get(key) ?? 0;
    seen.set(key, twins + 1);
    const id = `found:${key}${twins ? `:${twins}` : ''}`;
    const act = { do: 'found', hit } as const;
    if (hit.kind === 'files') {
      const row: SearchRow = {
        id,
        act,
        title: hit.rel,
        titleIsPath: true,
        glyph: 'file',
        mono: true,
        badge: baseName(split(hit.root).id),
        badgeTitle: split(hit.root).id,
      };
      files.push({ score: hit.score, row });
      continue;
    }
    const lead = hit.text.length - hit.text.trimStart().length;
    const row: SearchRow = {
      id,
      act,
      title: hit.text.trim(),
      at: [Math.max(0, hit.at[0] - lead), Math.max(0, hit.at[1] - lead)],
      mono: true,
    };
    const on = split(hit.session).machine;
    if (hit.kind === 'text') {
      const of = { title: baseName(hit.rel), path: hit.rel, machine: on };
      into(hit.path, of, { ...row, glyph: 'text', end: String(hit.line) });
      continue;
    }
    const agent = items.find((i) => i.session === hit.session);
    const machine = machines.find((m) => m.id === on)?.name;
    const title = [agent?.title ?? SEARCH_STR.agent, machine].filter(Boolean).join(' · ');
    into(hit.session, { title, machine: on }, { ...row, icon: agent?.icon, glyph: 'terminal' });
  }
  if (files.length)
    groups.push({
      key: 'found-files',
      rows: files.sort((a, b) => b.score - a.score).map((f) => f.row),
    });
  // Machine by machine, the open agent's first. The sort keeps each one's order of arrival.
  const first = openAgent ? split(openAgent).machine : undefined;
  const rank = ({ machine }: Group) =>
    machine === first ? -1 : machines.findIndex((m) => m.id === machine);
  const ordered = [...byKey].sort(([, a], [, b]) => rank(a) - rank(b));
  const titles = ordered.map(([, g]) => g.title);
  for (const [key, group] of ordered) {
    // Two files of one name are told apart by their folders.
    const twice = group.path && titles.indexOf(group.title) !== titles.lastIndexOf(group.title);
    add(key, group.rows, twice ? group.path : group.title);
  }
}
