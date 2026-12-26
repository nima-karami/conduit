import type { CSSProperties, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { IconSearch } from '../icons';
import { middleClickProps } from '../middle-click';
import { useSurface } from '../motion/surfaces';
import { BarOutline, barMenuSurface } from '../shell/bar-menu';
import { matchCombo } from '../shortcuts';
import { fuzzyScore } from '../workbench/fuzzy';
import type { PaletteBadgeTone } from './palette-state';

export interface PaletteEntry {
  id: string;
  title: string;
  /** The title is a relative path (a quick-open file): rendered so its file name is cut last. */
  titleIsPath?: boolean;
  subtitle?: string;
  group: string;
  icon?: ReactNode;
  // Human-readable key combo (e.g. "Ctrl + Shift + P"), shown right-aligned for
  // discoverability. Absent for commands with no bound shortcut.
  combo?: string;
  // One short tag beside the title, such as a quick-open file's folder.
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
  return (
    <>
      {chars.map(({ ch, at: i }) => {
        // Keyed by the character's position in a static, never-reordered string.
        return set.has(i) ? (
          <b key={i} className="palette__hl">
            {ch}
          </b>
        ) : (
          <span key={i}>{ch}</span>
        );
      })}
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

/** The phone layout keeps its own structure (../shell/window-size.ts). */
const PHONE_MAX_WIDTH = 599;

/** Where the app bar ends, or null where there is none to hang from. */
function useAppBarBottom(): number | null {
  const [bottom, setBottom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const bar = document.querySelector('.topbar')?.getBoundingClientRect();
      // A bar that is not shown has no height, and hanging from it would put the field off screen.
      setBottom(bar && bar.height > 0 && window.innerWidth > PHONE_MAX_WIDTH ? bar.bottom : null);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return bottom;
}

export function CommandPalette({
  items,
  commandItems = [],
  recentItems = [],
  placeholder,
  initialQuery = '',
  quickOpenCombo,
  onClose,
}: {
  items: PaletteEntry[];
  commandItems?: PaletteEntry[];
  recentItems?: PaletteEntry[];
  placeholder: string;
  initialQuery?: string;
  quickOpenCombo?: string;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const barBottom = useAppBarBottom();
  const hung = barBottom !== null;
  // The app bar's own field gives way; see has-cost.test.ts for why this is not `:has()`.
  useLayoutEffect(() => {
    if (!hung) return;
    document.body.setAttribute('data-palette-hung', '');
    return () => document.body.removeAttribute('data-palette-hung');
  }, [hung]);
  const panel = useRef<HTMLDivElement>(null);
  useSurface(
    panel,
    hung ? barMenuSurface('search', () => document.querySelector('.topbar .omnibar')) : null,
  );

  // `>` prefix switches to commands; an empty query shows recents.
  const { source, term } = useMemo(() => {
    if (query.startsWith('>')) return { source: commandItems, term: query.slice(1).trim() };
    const q = query.trim();
    if (q === '') {
      const sessions = items.filter((i) => i.group === 'Sessions');
      return { source: [...recentItems, ...sessions], term: '' };
    }
    return { source: items, term: q };
  }, [query, items, commandItems, recentItems]);

  const { groups, flat } = useMemo(() => {
    const order = [...new Set(source.map((i) => i.group))];
    const groups = order
      .map((g) => {
        const rows = rankEntries(
          source.filter((i) => i.group === g),
          term,
        ).slice(0, 50);
        return { g, rows };
      })
      .filter((x) => x.rows.length);
    const flat = groups.flatMap((x) => x.rows);
    return { groups, flat };
  }, [source, term]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `active` is an intentional trigger — the DOM query uses data-active not the value directly
  useEffect(() => {
    const el = listRef.current?.querySelector('[data-active="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (quickOpenCombo && query.trim() === '' && matchCombo(e.nativeEvent, quickOpenCombo)) {
      e.preventDefault();
      const count = groups.find(({ g }) => g === 'Recent')?.rows.length ?? 0;
      if (count > 0) setActive((index) => (index < count ? (index + 1) % count : 0));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (flat.length ? (a + 1) % flat.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (flat.length ? (a - 1 + flat.length) % flat.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const sel = flat[active];
      if (sel) {
        sel.run();
        onClose();
      }
    }
  };

  let idx = -1;
  return (
    <ModalLayer
      // Hung from the bar it registers itself, above.
      surface={hung ? null : undefined}
      onDismiss={onClose}
      opensMore
      backdropClass={`modal__backdrop palette__backdrop${hung ? ' palette__backdrop--hung' : ''}`}
      // Over the canvas that draws what hangs from the bar while it moves.
      {...(hung && { style: { zIndex: 'var(--layer-popover)' } })}
    >
      <div
        ref={panel}
        className={hung ? 'palette palette--hung' : 'palette'}
        style={hung ? ({ '--palette-bar': `${barBottom}px` } as CSSProperties) : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="palette__head">
          <input
            className="palette__input"
            autoFocus
            placeholder={placeholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
          />
          <IconSearch size={14} className="palette__glass" />
        </div>
        {hung && <BarOutline />}
        <div className="palette__list" ref={listRef}>
          {flat.length === 0 && <div className="palette__empty">No matches</div>}
          {groups.map(({ g, rows }) => (
            <div className="palette__group" key={g}>
              <div className="palette__gtitle">{g}</div>
              {rows.map((entry) => {
                idx++;
                const isActive = idx === active;
                const myIdx = idx;
                return (
                  <div
                    key={entry.id}
                    className={`palette__row ${isActive ? 'palette__row--active' : ''} ${
                      entry.current ? 'palette__row--current' : ''
                    }`}
                    data-active={isActive}
                    aria-current={entry.current || undefined}
                    onMouseMove={() => setActive(myIdx)}
                    onClick={() => {
                      entry.run();
                      onClose();
                    }}
                    {...middleClickProps(entry.runBackground ?? null)}
                  >
                    {entry.icon && <span className="palette__icon">{entry.icon}</span>}
                    {entry.titleIsPath ? (
                      <span className="palette__title palette__title--path" title={entry.title}>
                        <PathTitle text={entry.title} query={term} />
                      </span>
                    ) : (
                      <span className="palette__title">
                        <Highlighted text={entry.title} query={term} />
                      </span>
                    )}
                    {entry.subtitle && <span className="palette__sub">{entry.subtitle}</span>}
                    {entry.badge && (
                      <span
                        className="palette__badge"
                        data-tone={entry.badgeTone ?? 'neutral'}
                        title={entry.badgeTitle}
                      >
                        {entry.badge}
                      </span>
                    )}
                    {entry.combo && <kbd className="palette__combo">{entry.combo}</kbd>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </ModalLayer>
  );
}
