/**
 * The branch chip menu's "Switch branch" section: an inline list inside the chip's `Popover`,
 * which owns positioning and dismissal (docs/specs/archive/2026-09-23-mf-changes.md §2.3). Fetches the
 * repo's local branches via `git:refs`; the host enumerates and validates, the renderer never
 * spawns git. Rows are `role="menuitemradio"` with the current branch `aria-checked` and
 * pinned first.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { post, subscribe } from '../bridge';
import { IconBranch, IconCheck } from '../icons';
import { IconWorking } from '../loading/loading';
import { useHoverGate } from '../overlays/hover-gate';
import { focusOpened } from '../shell/dashboard-pointer-focus';
import { acceptsRepoResult } from './branch-chip-model';
import { branchRow, orderBranches } from './branch-menu';

const STR = {
  filterPlaceholder: 'Filter branches…',
  noOther: 'No other branches',
  noMatch: 'No matching branches',
  notSwitchable: 'No branches to switch to',
  loading: 'Loading branches…',
  switching: 'Switching…',
} as const;

interface RefsState {
  branches: string[];
  current: string | null;
  loaded: boolean;
  error: boolean;
}

export interface BranchSwitcherListProps {
  sessionId: string;
  repoRoot: string;
  switchable: boolean;
  switching: boolean;
  onSelect: (ref: string) => void;
  openedByMouse?: boolean;
  onArrowUpFromFilter: () => void;
}

export function BranchSwitcherList(props: BranchSwitcherListProps) {
  if (!props.switchable) {
    return (
      <div className="git-branch-menu">
        <div className="ctxmenu__item git-branch-menu__empty" aria-disabled>
          {STR.notSwitchable}
        </div>
      </div>
    );
  }
  return <SwitchableList {...props} />;
}

function SwitchableList({
  sessionId,
  repoRoot,
  switching,
  onSelect,
  openedByMouse = false,
  onArrowUpFromFilter,
}: BranchSwitcherListProps) {
  const [refs, setRefs] = useState<RefsState>({
    branches: [],
    current: null,
    loaded: false,
    error: false,
  });
  const [filter, setFilter] = useState('');
  // By name: another menu's answer about this repository can list the rows again.
  const [active, setActive] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const baseId = useId();

  useEffect(() => {
    post({ type: 'git:refs', sessionId, repoRoot });
    return subscribe((msg) => {
      if (msg.type !== 'git:refsResult' || !acceptsRepoResult(msg, sessionId, repoRoot)) return;
      setRefs({ branches: msg.branches, current: msg.current, loaded: true, error: !!msg.error });
    });
  }, [sessionId, repoRoot]);

  const [byMouse] = useState(openedByMouse);
  useEffect(() => focusOpened(inputRef.current, byMouse), [byMouse]);

  const ordered = useMemo(
    () => orderBranches(refs.branches, refs.current),
    [refs.branches, refs.current],
  );
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter((b) => b.toLowerCase().includes(q));
  }, [ordered, filter]);
  const selectable = useMemo(() => filtered.filter((b) => b !== refs.current), [filtered, refs]);
  const activeIndex = Math.max(0, active === null ? 0 : selectable.indexOf(active));
  // Rows land, re-list (a later refs reply) or re-filter under a pointer that may not move: each
  // restarts the gate, so Enter still takes the top match rather than whatever row slid under the
  // cursor.
  const hover = useHoverGate(JSON.stringify([refs.loaded, refs.current, filter, filtered]));

  useEffect(() => {
    if (activeIndex > 0)
      document
        .getElementById(`${baseId}-row-${selectable[activeIndex]}`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [baseId, selectable, activeIndex]);

  const pick = (ref: string) => {
    setPending(ref);
    onSelect(ref);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(selectable[Math.min(activeIndex + 1, selectable.length - 1)] ?? null);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (activeIndex === 0) onArrowUpFromFilter();
      else setActive(selectable[activeIndex - 1]);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const ref = selectable[activeIndex];
      if (ref && !switching) pick(ref);
    }
  };

  const emptyCopy = refs.error || filter.trim() ? STR.noMatch : STR.noOther;

  return (
    <div
      className="git-branch-menu"
      aria-busy={switching || !refs.loaded}
      data-pointer={hover.pointer}
    >
      <input
        ref={inputRef}
        type="text"
        className="git-branch-menu__filter"
        placeholder={STR.filterPlaceholder}
        value={filter}
        disabled={switching}
        onKeyDown={onKeyDown}
        onChange={(e) => {
          setFilter(e.target.value);
          setActive(null);
        }}
        aria-label={STR.filterPlaceholder}
      />

      {!refs.loaded && (
        <div className="ctxmenu__item" aria-disabled>
          <IconWorking size={14} />
          {STR.loading}
        </div>
      )}

      {refs.loaded && !refs.error && filtered.length > 0 && (
        <div role="menu" aria-label="Branches" className="ctxmenu__scroll">
          {filtered.map((b) => {
            const row = branchRow(b, refs.current, switching);
            const idx = selectable.indexOf(b);
            const isActive = !row.current && idx === activeIndex;
            return (
              <button
                key={b}
                id={`${baseId}-row-${b}`}
                type="button"
                role="menuitemradio"
                // aria-disabled — NOT `disabled` — carries "not a target", so the current
                // branch stops short of actionable without being drained to a disabled grey.
                aria-checked={row.current}
                aria-disabled={row.current || undefined}
                className={`ctxmenu__item git-branch-menu__row${
                  isActive ? ' ctxmenu__item--active' : ''
                }`}
                disabled={row.disabled}
                aria-busy={(switching && pending === b) || undefined}
                onPointerMove={(e) => {
                  if (hover.moved(e) && !row.current) setActive(b);
                }}
                onClick={() => {
                  if (row.actionable) pick(b);
                }}
              >
                <span className="ctxmenu__icon">
                  {switching && pending === b ? (
                    <IconWorking size={13} />
                  ) : (
                    <IconBranch size={13} />
                  )}
                </span>
                <span className="git-branch-menu__name" dir="ltr">
                  {b}
                </span>
                {switching && pending === b && <span className="sr-only">{STR.switching}</span>}
                {row.current && <IconCheck size={13} className="ctxmenu__check" />}
              </button>
            );
          })}
        </div>
      )}

      {refs.loaded && (refs.error || selectable.length === 0) && (
        <div className="ctxmenu__item git-branch-menu__empty" aria-disabled>
          {emptyCopy}
        </div>
      )}
    </div>
  );
}
