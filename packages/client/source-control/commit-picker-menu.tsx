/**
 * Review-tab source picker (docs/specs/archive/2026-06-29-review-commit-picker.md). A searchable, portaled
 * dropdown — opened from the git-band source trigger — for scoping the Review page to the working
 * tree, any recent commit, or a pasted SHA. Compare refs… opens the two-ref compare dialog
 * (spec 2026-09-05-review-mode.md §2.2). Commits load via `git:history`
 * (the host enumerates — the renderer never spawns git). Mirrors
 * {@link BranchSwitcherList}'s filter + keyboard model.
 */

import { isStaleHistory } from '@conduit/workspace/git-search';
import type { CommitNode } from '@conduit/workspace/protocol';
import type { ResolvedRange } from '@conduit/workspace/range-preset';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { post, subscribe } from '../bridge';
import type { ReviewSource } from '../editor/docs';
import { IconCheck, IconCompare, IconReview } from '../icons';
import { useSurface } from '../motion/surfaces';
import { useHoverGate } from '../overlays/hover-gate';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { relativeTime } from '../relative-time';
import { filterCommitsForPicker, isPastedSha } from '../review/review-commit';
import { buildPinnedSources, isPinnedRowChecked } from '../review/review-picker-rows';
import { workingSource } from '../review/review-scope';
import { visibleHeight } from '../shell/phone-viewport';
import { clampMenuPosition } from '../workbench/menu-position';

const STR = {
  filterPlaceholder: 'Search commits…',
  workingTree: 'Working tree',
  loading: 'Loading commits…',
  error: "Couldn't load commits",
  retry: 'Retry',
  noCommits: 'No commits yet',
  noMatch: 'No commits match',
  current: 'Current',
  reviewCommit: (sha: string) => `Review commit ${sha}`,
  label: 'Review source',
  compare: 'Compare refs…',
} as const;

/** Recent-commit cap; deep history is the History view's job (spec D3). */
const HISTORY_LIMIT = 150;
/** `git:history` has no error channel, so a true non-response is caught by this timeout and
 *  surfaced as a Retry-able error row rather than an indefinite spinner (spec D7). */
const LOAD_TIMEOUT_MS = 8000;

type Phase = 'loading' | 'loaded' | 'error';

const shortSha = (sha: string) => sha.slice(0, 7);

/** A flat, keyboard-navigable row carrying the source it selects. */
interface SourceRow {
  kind: 'source';
  id: string;
  source: ReviewSource;
  checked: boolean;
  render: () => React.ReactNode;
}

interface ActionRow {
  kind: 'action';
  id: string;
  action: () => void;
  render: () => React.ReactNode;
  separatorAfter?: boolean;
}

type PickerRow = SourceRow | ActionRow;

export function CommitPickerMenu({
  sessionId,
  repoRoot,
  source,
  triggerRef,
  onSelect,
  onClose,
  onOpenCompare,
}: {
  sessionId?: string;
  repoRoot: string | undefined;
  source?: ReviewSource;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onSelect: (next: ReviewSource) => void;
  onClose: () => void;
  onOpenCompare: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [commits, setCommits] = useState<CommitNode[]>([]);
  const [presets, setPresets] = useState<{
    unpushed: ResolvedRange | null;
    branchPoint: ResolvedRange | null;
  }>({ unpushed: null, branchPoint: null });
  const [filter, setFilter] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const baseId = useId();
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const surfaceId = useId();
  // Off screen until it is placed, which is no place to come from.
  useSurface(
    menuRef,
    pos && {
      id: `popover:${surfaceId}`,
      layer: 'menu',
      from: () => triggerRef.current?.getBoundingClientRect() ?? null,
    },
  );

  // Monotonic request id (latest-wins) — a slow earlier `git:historyResult` is dropped.
  const reqCounter = useRef(0);
  const latestReqId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useOverlayEntry('popover', onClose);

  const requestHistory = useMemo(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (!sessionId) {
        setPhase('loaded');
        setCommits([]);
        return;
      }
      reqCounter.current += 1;
      latestReqId.current = reqCounter.current;
      setPhase('loading');
      post({
        type: 'git:history',
        sessionId,
        limit: HISTORY_LIMIT,
        requestId: reqCounter.current,
        ...(repoRoot ? { repoRoot } : {}),
      });
      timer.current = setTimeout(() => setPhase('error'), LOAD_TIMEOUT_MS);
    },
    [sessionId, repoRoot],
  );

  useEffect(() => {
    requestHistory();
    const unsub = subscribe((msg) => {
      if (msg.type !== 'git:historyResult' || msg.sessionId !== sessionId) return;
      if ((msg.repoRoot ?? '') !== (repoRoot ?? '')) return;
      if (isStaleHistory(msg.requestId, latestReqId.current)) return;
      if (timer.current) clearTimeout(timer.current);
      setCommits(msg.commits);
      setPhase('loaded');
    });
    return () => {
      unsub();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [sessionId, repoRoot, requestHistory]);

  // Both presets are asked for once, when the menu opens. Each reply is latest-wins on its own
  // preset — the two races are independent, and an unresolvable one simply never sets a row.
  useEffect(() => {
    if (!sessionId) return;
    const ids = { unpushed: reqCounter.current + 1, branchPoint: reqCounter.current + 2 };
    reqCounter.current += 2;
    const unsub = subscribe((msg) => {
      if (msg.type !== 'git:resolveRangeResult' || msg.sessionId !== sessionId) return;
      if ((msg.repoRoot ?? '') !== (repoRoot ?? '')) return;
      if (msg.requestId !== ids[msg.preset]) return;
      const resolved = msg.base && msg.head ? { base: msg.base, head: msg.head } : null;
      setPresets((p) => ({ ...p, [msg.preset]: resolved }));
    });
    const root = repoRoot ? { repoRoot } : {};
    post({
      type: 'git:resolveRange',
      sessionId,
      preset: 'unpushed',
      requestId: ids.unpushed,
      ...root,
    });
    post({
      type: 'git:resolveRange',
      sessionId,
      preset: 'branchPoint',
      requestId: ids.branchPoint,
      ...root,
    });
    return unsub;
  }, [sessionId, repoRoot]);

  // Position below the trigger, clamped to the viewport (portaled + fixed). Re-run when the body
  // height changes (phase/filter) so a flip-above near the viewport bottom stays correct.
  // biome-ignore lint/correctness/useExhaustiveDependencies: phase/filter are reposition triggers, not read here.
  useEffect(() => {
    const t = triggerRef.current;
    const el = menuRef.current;
    if (!t || !el) return;
    const r = t.getBoundingClientRect();
    const m = el.getBoundingClientRect();
    setPos(
      clampMenuPosition(
        { x: r.left, y: r.bottom + 2 },
        { width: m.width, height: m.height },
        { width: window.innerWidth, height: visibleHeight() },
      ),
    );
  }, [triggerRef, phase, filter]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Dismiss on outside click / resize; the trigger is excluded so
  // its toggle click doesn't double-fire.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, triggerRef]);

  const currentSha = source?.kind === 'commit' ? source.sha : null;
  const filtered = useMemo(() => filterCommitsForPicker(commits, filter), [commits, filter]);
  const currentOffWindow =
    source?.kind === 'commit' && !commits.some((c) => c.sha === source.sha) ? source : null;
  const pastedSha = isPastedSha(filter);
  const showPasted = pastedSha !== null && filtered.length === 0;

  const rows: PickerRow[] = useMemo(() => {
    const out: PickerRow[] = [];
    out.push({
      kind: 'source',
      id: `${baseId}-working`,
      source: workingSource('all', repoRoot),
      checked: !source || source.kind === 'working',
      render: () => <span className="commit-picker__working">{STR.workingTree}</span>,
    });
    // Above every row that loads: a row that moves between press and release loses the click.
    out.push({
      kind: 'action',
      id: `${baseId}-compare`,
      action: onOpenCompare,
      separatorAfter: true,
      render: () => <span className="commit-picker__action">{STR.compare}</span>,
    });
    const pinned = buildPinnedSources(
      {
        head: commits[0] ? { sha: commits[0].sha, subject: commits[0].subject } : null,
        unpushed: presets.unpushed,
        branchPoint: presets.branchPoint,
      },
      repoRoot,
    );
    for (const p of pinned) {
      out.push({
        kind: 'source',
        id: `${baseId}-p-${p.id}`,
        source: p.source,
        checked: isPinnedRowChecked(p, source),
        render: () => (
          <>
            <span className="commit-picker__pinned" title={p.label}>
              {p.label}
            </span>
            <span className="commit-picker__subject" title={p.hint}>
              {p.hint}
            </span>
          </>
        ),
      });
    }
    if (currentOffWindow) {
      out.push({
        kind: 'source',
        id: `${baseId}-current`,
        source: currentOffWindow,
        checked: true,
        render: () => (
          <>
            <span className="commit-picker__sha" dir="ltr">
              {shortSha(currentOffWindow.sha)}
            </span>
            <span className="commit-picker__subject">
              {currentOffWindow.subject ?? shortSha(currentOffWindow.sha)}
            </span>
            <span className="commit-picker__hint">{STR.current}</span>
          </>
        ),
      });
    }
    for (const c of filtered) {
      out.push({
        kind: 'source',
        id: `${baseId}-c-${c.sha}`,
        source: {
          kind: 'commit',
          sha: c.sha,
          subject: c.subject,
          ...(repoRoot ? { repoRoot } : {}),
        },
        checked: c.sha === currentSha,
        render: () => (
          <>
            <span className="commit-picker__sha" dir="ltr">
              {shortSha(c.sha)}
            </span>
            <span className="commit-picker__subject" title={c.subject}>
              {c.subject}
            </span>
            <span className="commit-picker__date">{relativeTime(c.date * 1000)}</span>
          </>
        ),
      });
    }
    if (showPasted && pastedSha) {
      out.push({
        kind: 'source',
        id: `${baseId}-pasted`,
        source: { kind: 'commit', sha: pastedSha, ...(repoRoot ? { repoRoot } : {}) },
        checked: false,
        render: () => (
          <>
            <IconReview size={13} />
            <span className="commit-picker__subject">{STR.reviewCommit(shortSha(pastedSha))}</span>
          </>
        ),
      });
    }
    return out;
  }, [
    baseId,
    repoRoot,
    source,
    currentSha,
    currentOffWindow,
    filtered,
    showPasted,
    pastedSha,
    commits,
    presets,
    onOpenCompare,
  ]);

  // Rows land, re-list (a preset resolving late) or re-filter under a pointer that may not move:
  // each restarts the gate, so Enter still takes the top match rather than whatever row slid
  // under the cursor.
  const hover = useHoverGate(JSON.stringify([phase, filter, rows.map((r) => r.id)]));

  const clampedActive = Math.min(activeIndex, Math.max(rows.length - 1, 0));

  useEffect(() => {
    const id = rows[clampedActive]?.id;
    if (id)
      menuRef.current
        ?.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [clampedActive, rows]);

  const selectSource = (row: PickerRow | undefined) => {
    if (!row) return;
    if (row.kind === 'action') {
      row.action();
      onClose();
      return;
    }
    onSelect(row.source);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(rows.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      selectSource(rows[clampedActive]);
    }
  };

  const status = (() => {
    if (phase === 'loading') {
      return (
        <div className="ctxmenu__item commit-picker__status" aria-disabled>
          {STR.loading}
        </div>
      );
    }
    if (phase === 'error') {
      return (
        <div className="commit-picker__status commit-picker__status--error">
          <span>{STR.error}</span>
          <button
            type="button"
            className="btn btn--sm commit-picker__retry"
            onClick={requestHistory}
          >
            {STR.retry}
          </button>
        </div>
      );
    }
    if (commits.length === 0) {
      return (
        <div className="ctxmenu__item commit-picker__status" aria-disabled>
          {STR.noCommits}
        </div>
      );
    }
    if (filtered.length === 0 && !showPasted) {
      return (
        <div className="ctxmenu__item commit-picker__status" aria-disabled>
          {STR.noMatch}
        </div>
      );
    }
    return null;
  })();

  return createPortal(
    <div
      ref={menuRef}
      className="ctxmenu git-branch-menu commit-picker"
      style={
        {
          left: pos?.x ?? -9999,
          top: pos?.y ?? -9999,
          visibility: pos ? 'visible' : 'hidden',
          '--ctxmenu-top': pos ? `${pos.y}px` : undefined,
        } as React.CSSProperties
      }
      // A menu may not hold the filter box, so only the rows are a menu.
      role="group"
      aria-label={STR.label}
      aria-busy={phase === 'loading'}
      data-pointer={hover.pointer}
      onKeyDown={onKeyDown}
    >
      <input
        ref={inputRef}
        type="text"
        className="git-branch-menu__filter"
        placeholder={STR.filterPlaceholder}
        value={filter}
        role="combobox"
        aria-expanded
        aria-controls={`${baseId}-list`}
        aria-activedescendant={rows[clampedActive]?.id}
        aria-label={STR.filterPlaceholder}
        onChange={(e) => {
          setFilter(e.target.value);
          setActiveIndex(0);
        }}
      />

      <div
        id={`${baseId}-list`}
        className="ctxmenu__scroll commit-picker__list"
        // An empty menu is itself a fault.
        role={rows.length > 0 ? 'menu' : undefined}
        aria-label={rows.length > 0 ? STR.label : undefined}
      >
        {rows.map((row, i) => (
          <div key={row.id}>
            <button
              id={row.id}
              type="button"
              role={row.kind === 'action' ? 'menuitem' : 'menuitemradio'}
              aria-checked={row.kind === 'source' ? row.checked : undefined}
              className={`ctxmenu__item commit-picker__row${i === clampedActive ? ' ctxmenu__item--active' : ''}`}
              onPointerMove={(e) => {
                if (hover.moved(e)) setActiveIndex(i);
              }}
              onClick={() => selectSource(row)}
            >
              <span className="ctxmenu__icon">
                {row.kind === 'action' ? (
                  <IconCompare size={13} />
                ) : row.checked ? (
                  <IconCheck size={13} />
                ) : (
                  <span style={{ width: 13 }} />
                )}
              </span>
              {row.render()}
            </button>
            {row.kind === 'action' && row.separatorAfter && (
              <div className="ctxmenu__sep" role="separator" />
            )}
          </div>
        ))}
      </div>

      {status}
    </div>,
    document.body,
  );
}
