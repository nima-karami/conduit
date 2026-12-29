import { FIND_LIMITS, type FindHit } from '@conduit/workspace/contracts/find';
import { split } from '@conduit/workspace/contracts/machine-id';
import { folderKey } from '@conduit/workspace/folder-key';
import { fuzzyScore } from '@conduit/workspace/workbench/fuzzy';
import type { ComponentType, CSSProperties } from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import {
  IconChevron,
  IconClose,
  IconCloudOff,
  IconDoc,
  IconList,
  IconMonitor,
  IconRobot,
  IconSearch,
  IconTerminal,
} from '../icons';
import { Waiting } from '../loading/loading';
import { middleClickProps } from '../middle-click';
import { glide } from '../motion/gliding-field';
import { useSurface } from '../motion/surfaces';
import type { SearchPaneToggles } from '../search/search-pane';
import { BarOutline, barMenuSurface } from '../shell/bar-menu';
import { matchCombo } from '../shortcuts';
import { commandUsed, usedCommands } from './command-use';
import {
  findAsk,
  type Glyph,
  KINDS,
  type PaletteEntry,
  type SearchMachine,
  type SearchRow,
  searchResults,
} from './search-results';
import { parseSearch, removeSign, type SearchKind, typeInto } from './search-signs';
import { SEARCH_STR } from './search-strings';
import { type FindCall, useFind } from './use-find';

export type { PaletteEntry };

export type FileHit = Extract<FindHit, { kind: 'files' | 'text' }>;
export type TerminalHit = Extract<FindHit, { kind: 'terminal' }>;

/** What the bar needs to search beyond what the window already lists, and to open what it finds. */
export interface PaletteSearch {
  machines: readonly SearchMachine[];
  /** The open agent. */
  agent?: string;
  /** The open agent's own folders. */
  folders?: readonly string[];
  find: FindCall;
  openFile(hit: FileHit, background: boolean): void;
  openTerminal(hit: TerminalHit, words: { term: string; matchCase: boolean }): void;
  openInFiles(term: string, toggles: SearchPaneToggles): void;
}

const GLYPHS: Record<Exclude<Glyph, 'none'>, ComponentType<{ size?: number }>> = {
  agent: IconRobot,
  file: IconDoc,
  text: IconList,
  terminal: IconTerminal,
  command: IconChevron,
  machine: IconMonitor,
};

const TOGGLES: readonly {
  key: keyof SearchPaneToggles;
  text: string;
  label: string;
  /** With Alt: Tab goes through the results, so the keyboard needs its own way here. */
  code: string;
}[] = [
  { key: 'matchCase', text: 'Aa', label: SEARCH_STR.matchCase, code: 'KeyC' },
  { key: 'wholeWord', text: 'W', label: SEARCH_STR.wholeWord, code: 'KeyW' },
  { key: 'regex', text: '.*', label: SEARCH_STR.regex, code: 'KeyR' },
];
const TOGGLES_OF: Partial<Record<SearchKind, typeof TOGGLES>> = {
  '#': TOGGLES,
  $: TOGGLES.slice(0, 1),
};

/** More of a search is asked for once this little of the list is left below. */
const NEAR_END_PX = 200;

/** Render `text[from, to)` (code points) with the fuzzy-matched characters emphasised. The
 *  match is always taken over the WHOLE text, so a slice highlights what the full title matched. */
function Highlighted({
  text,
  query,
  from = 0,
  to,
}: {
  text: string;
  query: string;
  from?: number;
  to?: number;
}) {
  // `from`/`to` count code points; fuzzyScore's positions are UTF-16 offsets.
  let unit = 0;
  const chars = [...text]
    .map((ch) => {
      const at = unit;
      unit += ch.length;
      return { ch, at };
    })
    .slice(from, to);
  const m = query ? fuzzyScore(query, text) : null;
  if (!m?.positions.length) return <>{chars.map((c) => c.ch).join('')}</>;
  const set = new Set(m.positions);
  const runs: { text: string; hit: boolean; at: number }[] = [];
  for (const { ch, at } of chars) {
    const hit = set.has(at);
    const last = runs.at(-1);
    if (last && last.hit === hit) last.text += ch;
    else runs.push({ text: ch, hit, at });
  }
  return (
    <>
      {runs.map((run) =>
        run.hit ? (
          <b key={run.at} className="palette__hl">
            {run.text}
          </b>
        ) : (
          <span key={run.at}>{run.text}</span>
        ),
      )}
    </>
  );
}

/** A relative path as a title: the directory and the `/name` in separate boxes, so the
 *  directory is what ellipsizes and the file name — the part rows differ by — is cut last. */
function PathTitle({ text, query }: { text: string; query: string }) {
  const cut = [...text].lastIndexOf('/');
  if (cut <= 0) return <Highlighted text={text} query={query} />;
  return (
    <>
      <span className="palette__dir">
        <Highlighted text={text} query={query} to={cut} />
      </span>
      <span className="palette__name">
        <Highlighted text={text} query={query} from={cut} />
      </span>
    </>
  );
}

function RowTitle({ row, term }: { row: SearchRow; term: string }) {
  if (row.at) {
    const [from, to] = row.at;
    return (
      <span className="palette__title palette__title--mono">
        {row.title.slice(0, from)}
        <b className="palette__hl">{row.title.slice(from, to)}</b>
        {row.title.slice(to)}
      </span>
    );
  }
  const query = row.act.do === 'run' || row.act.do === 'found' ? term : '';
  const mono = row.mono ? ' palette__title--mono' : '';
  return row.titleIsPath ? (
    <span className={`palette__title palette__title--path${mono}`} title={row.title}>
      <PathTitle text={row.title} query={query} />
    </span>
  ) : (
    <span className={`palette__title${mono}`}>
      <Highlighted text={row.title} query={query} />
    </span>
  );
}

function RowIcon({ row }: { row: SearchRow }) {
  const Icon = row.glyph && row.glyph !== 'none' ? GLYPHS[row.glyph] : null;
  const icon = row.icon ?? (Icon && <Icon size={16} />);
  if (!icon && row.glyph !== 'none') return null;
  return <span className="palette__icon">{icon}</span>;
}

/** The phone layout keeps its own structure (../shell/window-size.ts). */
const PHONE_MAX_WIDTH = 599;

const barField = () => document.querySelector<HTMLElement>('.topbar .omnibar');
/** Without a field in the bar, ours stands this far above where the bar ends. */
const FIELD_ABOVE = 43;

interface BarPlace {
  /** Where the bar ends. */
  bottom: number;
  /** Where its own field starts. */
  field: number;
}

/** Null where there is no app bar to hang from. */
function useAppBar(): BarPlace | null {
  const [place, setPlace] = useState<BarPlace | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const bar = document.querySelector('.topbar')?.getBoundingClientRect();
      // A bar that is not shown has no height, and hanging from it would put the field off screen.
      if (!bar?.height || window.innerWidth <= PHONE_MAX_WIDTH) return setPlace(null);
      const field = barField()?.getBoundingClientRect();
      setPlace({ bottom: bar.bottom, field: field?.height ? field.top : bar.bottom - FIELD_ABOVE });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return place;
}

export function CommandPalette({
  items,
  commandItems = [],
  recentItems = [],
  initialQuery = '',
  quickOpenCombo,
  search,
  onClose,
}: {
  items: PaletteEntry[];
  commandItems?: PaletteEntry[];
  recentItems?: PaletteEntry[];
  initialQuery?: string;
  quickOpenCombo?: string;
  search: PaletteSearch;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  /** The row the person chose. Null: none, and the first one is selected. */
  const [selected, setSelected] = useState<string | null>(null);
  const [toggles, setToggles] = useState<SearchPaneToggles>({
    matchCase: false,
    wholeWord: false,
    regex: false,
  });
  /** Undefined: none was picked. Null is this computer. */
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [choosing, setChoosing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const ids = useId();
  const listId = `${ids}list`;
  const invalidId = `${ids}invalid`;

  const bar = useAppBar();
  const hung = bar !== null;
  const field = useRef<HTMLDivElement>(null);
  // The app bar's own field gives way; see has-cost.test.ts for why this is not `:has()`.
  useLayoutEffect(() => {
    if (!hung) return;
    const own = field.current;
    const theirs = barField();
    if (own && theirs) glide(own, theirs);
    document.body.setAttribute('data-palette-hung', '');
    return () => {
      document.body.removeAttribute('data-palette-hung');
      // Another view may have brought a bar of its own.
      const back = barField();
      if (own && back) glide(back, own);
    };
  }, [hung]);
  const drop = useRef<HTMLDivElement>(null);
  useSurface(drop, hung ? barMenuSurface('search', barField) : null);

  const parsed = parseSearch(query);
  const { local, kind, typed, term } = parsed;
  const { machines, agent } = search;
  const own = agent ? split(agent).machine : machines.some((m) => m.id === null) ? null : undefined;
  const machine = picked !== undefined ? picked : own;
  const picking = machines.length > 0 && (choosing || (local && machine === undefined));

  const ask = picking ? null : findAsk(parsed, { agent, machine, machines, toggles });
  const found = useFind(ask, search.find);
  const [used] = useState(usedCommands);
  const view = searchResults({
    search: parsed,
    items,
    commandItems,
    recentItems,
    machines,
    agent,
    machine,
    picking,
    found,
    used,
  });
  const rows = view.groups.flatMap((g) => g.rows);
  const chosen = rows.some((r) => r.id === selected);
  const activeId = chosen ? selected : (rows[0]?.id ?? null);
  const activeIndex = rows.findIndex((r) => r.id === activeId);
  const listed = view.groups.filter((g) => g.rows.length);
  const offline = view.groups.filter((g) => g.offline);

  const write = (next: string) => {
    setQuery(next);
    setSelected(null);
    setChoosing(false);
  };

  /** What the list is of: another one starts at its top. */
  const listOf = JSON.stringify([query, toggles, machine, picking]);
  const place = useRef<{ of: string; id: string | null; top: number } | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const was = place.current;
    if (was && was.of !== listOf) list.scrollTop = 0;
    const row = list.querySelector<HTMLElement>('[aria-selected="true"]');
    // Only a chosen row is kept where it is: otherwise the list would leave its top with the first.
    if (row && chosen && was && was.of === listOf && was.id === activeId)
      list.scrollTop += row.offsetTop - was.top;
    place.current = { of: listOf, id: activeId, top: row?.offsetTop ?? 0 };
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: `activeId` is the trigger; the row is read from the DOM
  useEffect(() => {
    if (chosen)
      listRef.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const { more } = found;
  const askNearEnd = () => {
    const list = listRef.current;
    if (list && list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_END_PX) more();
  };
  // A list the rows do not fill yet is never scrolled.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `found.hits` is the trigger
  useEffect(askNearEnd, [found.hits]);

  const words = term.slice(0, FIND_LIMITS.term);

  /** A hit below one of the open agent's folders opens there, whichever agent found it. */
  const opened = (hit: FileHit): FileHit => {
    const root = folderKey(hit.root);
    return agent && search.folders?.some((folder) => folderKey(folder) === root)
      ? { ...hit, session: agent }
      : hit;
  };

  /** What middle-click and Ctrl+Enter do: open the row's target behind, with the bar still open. */
  const behind = (row: SearchRow): (() => void) | null => {
    if (row.act.do === 'run') return row.act.entry.runBackground ?? null;
    if (row.act.do !== 'found' || row.act.hit.kind === 'terminal') return null;
    const { hit } = row.act;
    return () => search.openFile(opened(hit), true);
  };

  const act = (row: SearchRow, inBackground: boolean) => {
    const { act: does } = row;
    if (inBackground && (does.do === 'run' || does.do === 'found')) {
      behind(row)?.();
      return;
    }
    switch (does.do) {
      case 'type':
        write(does.query);
        inputRef.current?.focus();
        return;
      case 'machine':
        setPicked(does.machine);
        setChoosing(false);
        setSelected(null);
        inputRef.current?.focus();
        return;
      case 'run':
        // Commands are what is left beside agents and documents.
        if (!['Sessions', 'Files', 'Recent'].includes(does.entry.group)) commandUsed(does.entry.id);
        does.entry.run();
        break;
      case 'found':
        // With the words it was found with: the field may say others by now.
        if (does.hit.kind === 'terminal') search.openTerminal(does.hit, found.words);
        else search.openFile(opened(does.hit), false);
        break;
      case 'files':
        search.openInFiles(words, toggles);
    }
    onClose();
  };

  /** Enter before the answer, on a row of the words before or on none, waits for it. */
  const held = useRef<{ of: string; background: boolean } | null>(null);
  useEffect(() => {
    const waiting = held.current;
    if (!waiting) return;
    if (waiting.of === listOf && !found.answered) return;
    held.current = null;
    const row = rows[activeIndex];
    if (waiting.of === listOf && !found.stale && row?.act.do === 'found')
      act(row, waiting.background);
  });

  const step = (by: number) => {
    const next = rows[(activeIndex + by + rows.length) % rows.length];
    if (next) setSelected(next.id);
  };

  const toggleSet = kind ? TOGGLES_OF[kind] : undefined;
  const flip = (key: keyof SearchPaneToggles) => {
    setToggles((was) => ({ ...was, [key]: !was[key] }));
    setSelected(null);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const toggle =
      e.altKey && !e.ctrlKey && !e.metaKey && toggleSet?.find((t) => t.code === e.code);
    if (toggle) {
      e.preventDefault();
      flip(toggle.key);
      return;
    }
    if (quickOpenCombo && query.trim() === '' && matchCombo(e.nativeEvent, quickOpenCombo)) {
      e.preventDefault();
      const recent = view.groups.find((g) => g.key === 'recent')?.rows ?? [];
      const at = recent.findIndex((r) => r.id === activeId);
      // Recent[0] is what is already open, so the first press goes past it.
      const next = recent[at < 0 ? Math.min(1, recent.length - 1) : (at + 1) % recent.length];
      if (next) setSelected(next.id);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'Tab' && listed.length > 1) {
      e.preventDefault();
      const at = listed.findIndex((g) => g.rows.some((r) => r.id === activeId));
      const next = listed[(at + (e.shiftKey ? -1 : 1) + listed.length) % listed.length];
      setSelected(next?.rows[0]?.id ?? null);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const row = rows[activeIndex];
      const background = e.ctrlKey || e.metaKey;
      const early = row ? row.act.do === 'found' && found.stale : ask && !found.answered;
      held.current = early ? { of: listOf, background } : null;
      if (row && !early) act(row, background);
    } else if (e.key === 'Backspace' && typed === '' && (local || kind)) {
      e.preventDefault();
      write(removeSign(query));
    }
  };

  // The overlay stack takes Escape before the field hears it.
  const onEscape = () => {
    if (choosing) setChoosing(false);
    else if (query) write('');
    else onClose();
  };

  const rowId = (index: number) => `${ids}row${index}`;
  const machineName = machines.find((m) => m.id === machine)?.name;
  let index = -1;
  return (
    <ModalLayer
      // Hung from the bar it registers itself, above.
      surface={hung ? null : undefined}
      onDismiss={onClose}
      onEscape={onEscape}
      opensMore
      backdropClass={`modal__backdrop palette__backdrop${hung ? ' palette__backdrop--hung' : ''}`}
      // Over the canvas that draws what hangs from the bar while it moves.
      {...(hung && { style: { zIndex: 'var(--layer-popover)' } })}
    >
      <div
        className={hung ? 'palette palette--hung' : 'palette'}
        style={
          bar
            ? ({
                '--palette-top': `${bar.field}px`,
                '--palette-head': `${bar.bottom - bar.field}px`,
              } as CSSProperties)
            : undefined
        }
        onClick={(e) => e.stopPropagation()}
      >
        <div className="palette__head">
          <div ref={field} className={hung ? 'palette__field gliding-field' : 'palette__field'}>
            {local && (
              <button
                type="button"
                className="palette__chip"
                aria-label={machineName ? SEARCH_STR.machineNamed(machineName) : SEARCH_STR.machine}
                aria-pressed={picking}
                title={SEARCH_STR.machine}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setChoosing((was) => !was);
                  setSelected(null);
                }}
              >
                <IconMonitor size={13} />
                {machineName}
              </button>
            )}
            {kind && <KindChip kind={kind} />}
            <input
              ref={inputRef}
              data-glide="words"
              className="palette__input"
              role="combobox"
              aria-label={SEARCH_STR.field}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={listId}
              aria-activedescendant={activeIndex < 0 ? undefined : rowId(activeIndex)}
              aria-invalid={found.invalid || undefined}
              aria-describedby={found.invalid ? invalidId : undefined}
              autoFocus
              spellCheck={false}
              placeholder={local || kind ? '' : SEARCH_STR.field}
              value={typed}
              onChange={(e) => write(typeInto(query, e.target.value))}
              onKeyDown={onKey}
            />
            {found.invalid && (
              <span id={invalidId} className="palette__invalid" role="status">
                {SEARCH_STR.invalid}
              </span>
            )}
            {toggleSet?.map(({ key, text, label, code }) => (
              <button
                key={key}
                type="button"
                className="palette__toggle"
                aria-label={label}
                title={`${label} (Alt + ${code.slice(3)})`}
                aria-keyshortcuts={`Alt+${code.slice(3)}`}
                aria-pressed={toggles[key]}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => flip(key)}
              >
                {text}
              </button>
            ))}
            <IconSearch size={14} className="palette__glass gliding-field__end" />
            <button
              type="button"
              className="palette__close"
              aria-label={SEARCH_STR.close}
              onClick={onClose}
            >
              <IconClose size={16} />
            </button>
          </div>
        </div>
        <div ref={drop} className="palette__drop">
          {hung && <BarOutline />}
          <div className="palette__list" ref={listRef} onScroll={askNearEnd}>
            {view.noMatch && <div className="palette__empty">{SEARCH_STR.noMatch}</div>}
            <div id={listId} role="listbox" aria-label={SEARCH_STR.results}>
              {listed.map((group) => (
                <div
                  className="palette__group"
                  key={group.key}
                  role="group"
                  aria-label={group.title}
                >
                  {group.title && <div className="palette__gtitle">{group.title}</div>}
                  {group.rows.map((row) => {
                    index++;
                    const on = row.id === activeId;
                    return (
                      <button
                        type="button"
                        role="option"
                        id={rowId(index)}
                        tabIndex={-1}
                        key={row.id}
                        className={`palette__row${on ? ' palette__row--active' : ''}${
                          row.current ? ' palette__row--current' : ''
                        }`}
                        data-active={on}
                        aria-selected={on}
                        aria-current={row.current || undefined}
                        onMouseMove={() => setSelected(row.id)}
                        onClick={(e) => act(row, e.ctrlKey || e.metaKey)}
                        {...middleClickProps(behind(row), (e) => e.preventDefault())}
                      >
                        <RowIcon row={row} />
                        <RowTitle row={row} term={term} />
                        {row.end && <span className="palette__sub">{row.end}</span>}
                        {row.badge && (
                          <span
                            className="palette__badge"
                            data-tone={row.badgeTone ?? 'neutral'}
                            title={row.badgeTitle}
                          >
                            {row.badge}
                          </span>
                        )}
                        {row.combo && <kbd className="palette__combo">{row.combo}</kbd>}
                        {row.sign && <kbd className="palette__sign">{row.sign}</kbd>}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            {found.waiting && !picking && (
              <Waiting kind="rows" label={SEARCH_STR.waiting} room={150} />
            )}
            {view.notes.map((note) => (
              <div className="palette__note" key={note}>
                {note}
              </div>
            ))}
            {offline.map((group) => (
              <div className="palette__gtitle palette__offline" key={group.key}>
                {group.title}
                <span role="img" aria-label={SEARCH_STR.offline} title={SEARCH_STR.offline}>
                  <IconCloudOff size={13} />
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </ModalLayer>
  );
}

function KindChip({ kind }: { kind: SearchKind }) {
  const { label, glyph } = KINDS[kind];
  const Icon = glyph === 'none' ? null : GLYPHS[glyph];
  return (
    <span className="palette__chip">
      {Icon && <Icon size={13} />}
      <span className="palette__kind">{label}</span>
    </span>
  );
}
