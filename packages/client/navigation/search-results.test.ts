import type { FindHit } from '@conduit/workspace/contracts/find';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { fuzzyScore } from '@conduit/workspace/workbench/fuzzy';
import { describe, expect, it } from 'vitest';
import {
  findAsk,
  type PaletteEntry,
  rankEntries,
  type SearchInput,
  type SearchView,
  searchResults,
} from './search-results';
import { parseSearch } from './search-signs';

const BENCH = '11111111-1111-4111-8111-111111111111';

const entry = (group: string, title: string, extra: Partial<PaletteEntry> = {}): PaletteEntry => ({
  id: `${group}:${title}`,
  title,
  group,
  run: () => {},
  ...extra,
});
const agent = (name: string, machine: string | null, lastActive: number) =>
  entry('Sessions', name, { session: qualify(machine, name), machine, lastActive });

const items = [
  agent('Payment tests', null, 1),
  agent('Checkout refactor', null, 3),
  agent('Cart page', BENCH, 2),
  entry('Agents', 'Codex', { subtitle: 'Start a session' }),
  entry('Files', 'src/checkout.ts'),
  entry('Files', 'src/cart.ts'),
];
const machines = [
  { id: null, name: 'This computer', online: true },
  { id: BENCH, name: 'Build bench', online: true },
];
const commandItems = [
  entry('Commands', 'Word wrap', { combo: 'Alt Z' }),
  entry('Sessions', 'Switch to: Cart page', { id: 'goto:Cart page' }),
  entry('Settings', 'Open Settings'),
];

const found = {
  hits: [] as FindHit[],
  partial: false,
  skipped: false,
  complete: true,
  invalid: false,
  settled: true,
  offline: [],
  failed: [],
  old: [],
};

const view = (query: string, extra: Partial<SearchInput> = {}): SearchView =>
  searchResults({
    search: parseSearch(query),
    items,
    commandItems,
    recentItems: [entry('Recent', 'readme.md', { id: 'recent:file:all:/w/readme.md' })],
    machines,
    agent: 's1',
    machine: null,
    picking: false,
    found,
    ...extra,
  });
const shape = (v: SearchView) =>
  v.groups.map((g) => [g.title ?? '', g.rows.map((r) => r.title)] as const);
const titles = (v: SearchView) => v.groups.flatMap((g) => g.rows.map((r) => r.title));

describe('nothing typed', () => {
  it('lists the signs with their characters, then recent documents and agents', () => {
    const v = view('');
    expect(v.groups[0]?.rows.map((r) => [r.title, r.sign])).toEqual([
      ['Agents', '@'],
      ['Files', '/'],
      ['Text in files', '#'],
      ['Terminals', '$'],
      ['Commands', '>'],
      ['This computer', '~'],
    ]);
    expect(shape(v)[1]).toEqual([
      'Recent',
      ['readme.md', 'Checkout refactor', 'Cart page', 'Payment tests'],
    ]);
  });
});

describe('without a sign', () => {
  it('groups agents, files and commands, best first, a few of each', () => {
    expect(shape(view('c'))).toEqual([
      ['Agents', ['Cart page', 'Checkout refactor']],
      ['Files', ['src/cart.ts', 'src/checkout.ts']],
      ['Commands', ['Codex']],
    ]);
    const many = Array.from({ length: 9 }, (_, i) => agent(`agent ${i}`, null, i));
    expect(titles(view('agent', { items: many }))).toHaveLength(4);
  });

  it('counts an agent definition as a command, and does not list an agent twice', () => {
    expect(shape(view('codex'))).toEqual([['Commands', ['Codex']]]);
    expect(titles(view('cart page'))).toEqual(['Cart page']);
  });

  it('names the machine of each agent when there is more than one', () => {
    expect(view('cart').groups[0]?.rows[0]?.end).toBe('Build bench');
  });

  it('keeps only one machine after ~', () => {
    expect(shape(view('~c', { machine: BENCH }))).toEqual([
      ['Agents', ['Cart page']],
      ['Commands', ['Codex']],
    ]);
  });
});

describe('one sign', () => {
  it('lists only that kind, untitled, with more rows', () => {
    const many = Array.from({ length: 9 }, (_, i) => agent(`agent ${i}`, null, i));
    const v = view('@agent', { items: many });
    expect(v.groups).toHaveLength(1);
    expect(v.groups[0]?.title).toBeUndefined();
    expect(titles(v)).toHaveLength(9);
    expect(titles(view('>s'))).toEqual(expect.arrayContaining(['Switch to: Cart page']));
  });

  it('shows the latest used agents and the recent files before a term, and no line for `#`', () => {
    expect(titles(view('@'))).toEqual(['Checkout refactor', 'Cart page', 'Payment tests']);
    expect(titles(view('/'))).toEqual(['readme.md']);
    expect(titles(view('>'))).toEqual([
      'Word wrap',
      'Switch to: Cart page',
      'Open Settings',
      'Codex',
    ]);
    expect(titles(view('#'))).toEqual([]);
    expect(titles(view('$a'))).toEqual([]);
    expect(view('$a').noMatch).toBe(false);
  });

  it('offers ~ for files and text when no agent is open', () => {
    const v = view('#retry', { agent: undefined });
    expect(v.groups.flatMap((g) => g.rows.map((r) => [r.title, r.sign, r.act]))).toEqual([
      ['This computer', '~', { do: 'type', query: '~#retry' }],
    ]);
  });

  it('lists the kinds behind ~ alone', () => {
    expect(view('~').groups[0]?.rows.map((r) => r.sign)).toEqual(['~@', '~/', '~#', '~$']);
  });

  it('lists the machines to pick from', () => {
    const v = view('~', { picking: true, machine: undefined });
    expect(titles(v)).toEqual(['This computer', 'Build bench']);
  });
});

const text = (path: string, line: number, words: string): FindHit => ({
  kind: 'text',
  session: 's1',
  root: '/w/shop',
  path: `/w/shop/${path}`,
  rel: path,
  line,
  column: 1,
  text: words,
  at: [words.indexOf('step'), words.indexOf('step') + 4],
});
const terminal = (session: string, words: string): FindHit => ({
  kind: 'terminal',
  session,
  sameBelow: 0,
  text: words,
  at: [0, 4],
});

describe('what the machines find', () => {
  it('groups text by file, with the line number at the end and the indent gone', () => {
    const v = view('#step', {
      found: {
        ...found,
        hits: [
          text('src/a.ts', 2, '  const step = 1;'),
          text('src/b.ts', 9, 'step()'),
          text('src/a.ts', 7, 'step = 2;'),
        ],
      },
    });
    expect(shape(v)).toEqual([
      ['a.ts', ['const step = 1;', 'step = 2;']],
      ['b.ts', ['step()']],
    ]);
    const row = v.groups[0]?.rows[0];
    expect([row?.end, row?.at]).toEqual(['2', [6, 10]]);
  });

  it('groups terminals by agent and machine', () => {
    const v = view('$pass', {
      found: {
        ...found,
        hits: [
          terminal('Checkout refactor', 'pass one'),
          terminal(qualify(BENCH, 'Cart page'), 'pass two'),
        ],
      },
    });
    expect(shape(v).map(([title]) => title)).toEqual([
      'Checkout refactor · This computer',
      'Cart page · Build bench',
    ]);
  });

  it('says in one line that nothing matches, and offers the words elsewhere', () => {
    const v = view('#zzz');
    expect(v.noMatch).toBe(true);
    expect(v.groups.flatMap((g) => g.rows.map((r) => r.sign))).toEqual(['@', '/', '$']);
    expect(v.groups[0]?.rows[0]?.act).toEqual({ do: 'type', query: '@zzz' });
    expect(view('~#zzz').groups.flatMap((g) => g.rows.map((r) => r.sign))).toContain('#');
    expect(view('#zzz', { found: { ...found, settled: false } }).noMatch).toBe(false);
    expect(view('#zzz(', { found: { ...found, invalid: true } }).noMatch).toBe(false);
  });

  it('does not say that nothing matches when a machine searched only part', () => {
    const v = view('~$zzz', { found: { ...found, partial: true, complete: true } });
    expect([v.noMatch, v.notes]).toEqual([false, ['Not everything could be searched']]);
  });

  it('says so beside the hits when something was skipped', () => {
    const hits = [terminal('s1', 'step')];
    const some = { ...found, partial: true, hits };
    expect(view('~$step', { found: some }).notes).not.toContain('Not everything could be searched');
    expect(view('~$step', { found: { ...some, skipped: true } }).notes).toContain(
      'Not everything could be searched',
    );
  });

  it('says that nothing matches beside an offline or an older machine, and names it', () => {
    const away = view('~$zzz', { machine: BENCH, found: { ...found, offline: [BENCH] } });
    expect(away.noMatch).toBe(true);
    expect(away.groups.some((g) => g.offline && g.title === 'Build bench')).toBe(true);
    const old = view('$zzz', { found: { ...found, old: [BENCH] } });
    expect([old.noMatch, old.notes]).toEqual([
      true,
      ['Update Conduit on Build bench to search it'],
    ]);
  });

  it('ends a limited text search with a row that takes it to Files', () => {
    const limited = { ...found, partial: true, hits: [text('a.ts', 1, 'step')] };
    const last = view('#step', { found: limited }).groups.at(-1)?.rows.at(-1);
    expect([last?.title, last?.end, last?.act]).toEqual([
      '1 shown',
      'Open in Files',
      { do: 'files' },
    ]);
    const elsewhere = view('$step', {
      found: { ...found, partial: true, hits: [terminal('s1', 'step')] },
    });
    expect(elsewhere.notes).toEqual(['1 shown']);
  });

  it('names an offline machine at the end, and no error', () => {
    const away = [machines[0]!, { ...machines[1]!, online: false }];
    const v = view('$step', {
      machines: away,
      found: { ...found, hits: [terminal('s1', 'step')] },
    });
    expect(v.groups.at(-1)).toMatchObject({ title: 'Build bench', offline: true, rows: [] });
    const failed = view('~$step', { machine: BENCH, found: { ...found, offline: [BENCH] } });
    expect(failed.groups.some((g) => g.offline && g.title === 'Build bench')).toBe(true);
  });

  it('asks to update an older machine, and still opens the text search in Files', () => {
    const v = view('#step', { found: { ...found, old: [BENCH] } });
    expect(v.notes).toEqual(['Update Conduit on Build bench to search it']);
    expect(v.noMatch).toBe(false);
    expect(titles(v)).toEqual(['Open in Files']);
  });
});

describe('what is asked', () => {
  const ask = (query: string, agentId: string | null = 's1') =>
    findAsk(parseSearch(query), {
      agent: agentId ?? undefined,
      machine: null,
      machines: [...machines, { id: 'off', name: 'Off', online: false }],
      toggles: { matchCase: true, wholeWord: false, regex: true },
    });

  it('asks nothing for what the window already has, or for one character of # and $', () => {
    for (const query of ['', 'ab', '@ab', '>ab', '/ab', '#a', '$a', '~/', '~@ab']) {
      expect(ask(query), query).toBeNull();
    }
    expect(ask('#ab', null)).toBeNull();
  });

  it('asks the open agent for text, and one machine after ~', () => {
    expect(ask('#ab', qualify(BENCH, 's2'))).toEqual({
      kind: 'text',
      term: 'ab',
      matchCase: true,
      wholeWord: false,
      regex: true,
      targets: [{ machine: BENCH, session: 's2' }],
    });
    expect(ask('~#ab')?.targets).toEqual([{ machine: null }]);
    expect(ask('~/a')).toEqual({ kind: 'files', term: 'a', targets: [{ machine: null }] });
  });

  it('asks every machine that is online for terminals', () => {
    expect(ask('$ab')).toEqual({
      kind: 'terminal',
      term: 'ab',
      matchCase: true,
      targets: [{ machine: null }, { machine: BENCH }],
    });
    expect(ask('~$ab')?.targets).toEqual([{ machine: null }]);
  });
});

const ranked = (id: string, title: string, keywords?: string[]): PaletteEntry => ({
  id,
  title,
  group: 'Commands',
  keywords,
  run: () => {},
});
const ids = (rows: PaletteEntry[]) => rows.map((r) => r.id);

describe('rankEntries', () => {
  it('finds an entry by a keyword that is not a subsequence of its title', () => {
    const timed = ranked('cmd:timedMessage', 'Send timed message…', ['interval', 'schedule']);
    expect(fuzzyScore('interval', timed.title)).toBeNull();
    expect(ids(rankEntries([ranked('cmd:new', 'New session'), timed], 'interval'))).toEqual([
      'cmd:timedMessage',
    ]);
  });

  it('ranks a title match above a keyword match with a higher raw score', () => {
    // The keyword is an exact hit (big score) while the title is only a weak scattered
    // subsequence — the tier, not the score, has to decide.
    const kwOnly = ranked('kw', 'Send timed message…', ['diff']);
    const titled = ranked('title', 'Undiffuse the aggregate reporting pipeline');
    const kwScore = fuzzyScore('diff', 'diff')?.score ?? 0;
    const titleScore = fuzzyScore('diff', titled.title)?.score ?? 0;
    expect(titleScore).toBeLessThan(kwScore);
    expect(ids(rankEntries([kwOnly, titled], 'diff'))).toEqual(['title', 'kw']);
  });

  it('drops entries matching neither title nor keywords', () => {
    const rows = rankEntries(
      [ranked('a', 'New session', ['create']), ranked('b', 'Save All')],
      'zzqq',
    );
    expect(rows).toEqual([]);
  });

  it('ranks keyword-only matches among themselves by fuzzy score', () => {
    // 'timer' is exact on one, a scattered subsequence on the other.
    const exact = ranked('exact', 'Alpha', ['timer']);
    const loose = ranked('loose', 'Beta', ['optimizer']);
    expect(fuzzyScore('timer', 'optimizer')).not.toBeNull();
    expect(ids(rankEntries([loose, exact], 'timer'))).toEqual(['exact', 'loose']);
  });

  it('returns every entry, in source order, for an empty term', () => {
    const rows = [
      ranked('a', 'New session', ['create']),
      ranked('b', 'Save All'),
      ranked('c', 'Zzz'),
    ];
    expect(ids(rankEntries(rows, ''))).toEqual(['a', 'b', 'c']);
  });

  it.each([
    ['portfolio', 'session:dev', 'Portfolio dev', 'Sessions'],
    ['codex', 'agent:codex', 'Codex CLI', 'Agents'],
    ['hero', 'file:/p/components/Hero.tsx', 'components/Hero.tsx', 'Files'],
  ])('finds %s in the quick-open entries', (query, id, title, group) => {
    const items: PaletteEntry[] = [
      { ...ranked('session:dev', 'Portfolio dev'), group: 'Sessions' },
      { ...ranked('agent:codex', 'Codex CLI'), group: 'Agents' },
      { ...ranked('file:/p/components/Hero.tsx', 'components/Hero.tsx'), group: 'Files' },
    ];
    expect(rankEntries(items, query)).toEqual([expect.objectContaining({ id, title, group })]);
  });

  it('treats a missing keywords array as no keywords', () => {
    expect(rankEntries([ranked('a', 'New session')], 'interval')).toEqual([]);
  });
});

describe('what was found', () => {
  const file = (rel: string, score: number): FindHit => ({
    kind: 'files',
    session: 's1',
    root: '/w',
    path: `/w/${rel}`,
    rel,
    score,
  });

  it('orders file names by score, best first, however they came', () => {
    const hits = [file('weak.ts', 1), file('weaker.ts', 0), file('app.ts', 9)];
    const v = view('~/app', { found: { ...found, hits } });
    expect(titles(v)).toEqual(['app.ts', 'weak.ts', 'weaker.ts']);
  });

  it('keeps the id of a row when a better one arrives above it', () => {
    const ids = (hits: FindHit[]) =>
      view('~/app', { found: { ...found, hits } }).groups[0]?.rows.map((r) => r.id);
    const [weak] = ids([file('weak.ts', 1)]) ?? [];
    expect(ids([file('weak.ts', 1), file('app.ts', 9)])?.[1]).toBe(weak);
    expect(ids([file('other.ts', 1)])?.[0]).not.toBe(weak);
  });

  it('groups terminals by machine, the open agent’s first, each in the order it came', () => {
    const at = (session: string): FindHit => ({
      kind: 'terminal',
      session,
      sameBelow: 0,
      text: session,
      at: [0, 1],
    });
    const hits = ['a', 'b', 'c', 'd'].map((id, i) => at(qualify(i % 2 ? BENCH : null, id)));
    const order = (agent: string) =>
      titles(view('$ab', { agent, found: { ...found, hits } })).map((t) => t.slice(-1));
    expect(order('s1')).toEqual(['a', 'c', 'b', 'd']);
    expect(order(qualify(BENCH, 's1'))).toEqual(['b', 'd', 'a', 'c']);
  });

  it('offers the words elsewhere as they are looked for, not with their backslash', () => {
    const v = view('\\#zzz');
    expect(v.noMatch).toBe(true);
    expect(v.groups.at(-1)?.rows.map((r) => r.act)[0]).toEqual({ do: 'type', query: '@#zzz' });
  });

  it('puts the commands last run first behind >, then the rest as they are', () => {
    const v = view('>', { used: ['Settings:Open Settings', 'Agents:Codex'] });
    expect(titles(v)).toEqual(['Open Settings', 'Codex', 'Word wrap', 'Switch to: Cart page']);
  });

  it.each([
    ['@', 'Sessions', 50],
    ['/', 'Files', 50],
    ['>', 'Commands', 200],
  ])('says how many are shown when the list behind %s is cut', (sign, group, limit) => {
    const many = Array.from({ length: limit + 1 }, (_, i) =>
      entry(group, `row ${i}`, group === 'Sessions' ? { session: `s${i}` } : {}),
    );
    const v = view(sign, { items: many, commandItems: [], recentItems: [] });
    expect([titles(v).length, v.notes]).toEqual([limit, [`${limit} shown`]]);
    expect(view(sign, { items: many.slice(1), commandItems: [], recentItems: [] }).notes).toEqual(
      [],
    );
  });
});
