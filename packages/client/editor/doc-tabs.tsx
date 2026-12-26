import type { ResolvedSessionIcon } from '@conduit/workspace/session-icon';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { LiveMark, type MarkState, ProgramMark } from '../agent-marks/live-mark';
import { ContextMenu, type MenuState } from '../components/context-menu';
import { isPanelDragTarget } from '../drag-drop/drag-guard';
import { leftDropTarget, pointerInsertionIndex } from '../drag-drop/reorder-drop';
import { stampFileDrag } from '../files/file-drag-data';
import {
  IconBranch,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconReview,
  IconSplit,
  IconWarning,
} from '../icons';
import { middleClickProps } from '../middle-click';
import { liftGhost } from '../motion/drag-ghost';
import { useSlidingStrip } from '../motion/strip';
import { useSurface } from '../motion/surfaces';
import { agentRow, markOf, useTraveller } from '../motion/travellers';
import { useSettings } from '../settings/settings';
import { comboHint } from '../shortcuts';
import { menuToggleIntent } from '../workbench/menu-toggle';
import { insertionEdge, isUnchangedInsertion } from '../workbench/reorder';
import { AUTO_SAVE_COPY } from './auto-save-copy';
import { getDirtySnapshot, subscribeDirty } from './dirty-store';
import { type GroupIndex, splitBehavior } from './doc-groups';
import { isDocDirty, type OpenDoc } from './docs';
import type { FileSaveStatus } from './file-save-controller';
import { useFocusTargetRef } from './focus-targets';
import { groupTab } from './group-surfaces';
import { saveDocByPath } from './save-registry';
import { SPLIT_COPY } from './split-editor-copy';
import { acceptTabDrop, beginTabDrag, endTabDrag, tabDragOf, tabTerminalPath } from './tab-drag';
import { isStripOverflowing, scrollTargetTabId, TERMINAL_TABID } from './tab-overflow';

/** Subscribe to the shared dirty set so each tab can show an unsaved-changes dot. */
function useDirtySet(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeDirty, getDirtySnapshot, getDirtySnapshot);
}

const NO_SAVE_STATUSES: ReadonlyMap<string, FileSaveStatus> = new Map();

const tabName = (title: string, preview: boolean, state: string | false) =>
  preview || state
    ? `${title}${preview ? ' (preview)' : ''}${state ? `, ${state}` : ''}`
    : undefined;

const conflictOf = (d: OpenDoc, saves: ReadonlyMap<string, { phase: string }>): boolean =>
  saves.get(d.path)?.phase === 'conflict';

const FIRST_TAB_ON = ['.tabbar > .tab', '.tabbar__tabs:first-child > .tab:first-child']
  .flatMap((tab) => [`${tab}.tab--active`, `${tab}.tab--current`])
  .join();

export function DocTabs({
  group,
  groupActive,
  showTerminal,
  split,
  onStripContextMenu,
  docs,
  activeId,
  previewIds,
  terminalLabel,
  terminalIcon,
  terminalState,
  terminalAgent,
  terminalFocusKey,
  onSelect,
  onClose,
  onTabContextMenu,
  onTerminalTabContextMenu,
  onReorder,
  onPinDoc,
  onMoveTab,
  moveGrip,
  flashTabId = null,
  saveStatuses = NO_SAVE_STATUSES,
  trailing,
}: {
  group: GroupIndex;
  /** The strip's group is the active one: its active tab takes the full active treatment. */
  groupActive: boolean;
  /** Group 1 only (spec I5). */
  showTerminal: boolean;
  split: { disabledReason: string | null; onSplit: () => void };
  onStripContextMenu?: (e: React.MouseEvent) => void;
  docs: OpenDoc[];
  activeId: string | null;
  previewIds: ReadonlySet<string>;
  terminalLabel: string;
  // Resolved icon for the terminal tab — the active session's icon (iconOverride,
  // appIcon, or agent-derived kind), falling back to the plain terminal glyph.
  terminalIcon: ResolvedSessionIcon;
  /** Absent when no agent is shown, and its mark then stands still. */
  terminalState?: MarkState;
  /** The agent whose terminal it is. */
  terminalAgent?: string;
  terminalFocusKey?: string;
  /** The strip's right end, before Split: the session pill (docs/plans/2026-11-14-request-queue-ui.plan.md Decisions #2). */
  trailing?: React.ReactNode;
  onSelect: (id: string | null) => void;
  /** `byKey` leaves focus to the strip while it has a tab left. Resolves false on a cancel. */
  onClose: (id: string, byKey?: boolean) => unknown;
  onTabContextMenu?: (e: React.MouseEvent, doc: OpenDoc) => void;
  onTerminalTabContextMenu?: (e: React.MouseEvent) => void;
  onReorder?: (dragId: string, targetId: string | null) => void;
  /** Promote a preview tab (file/diff/commit-diff) to a permanent one — double-clicking it. */
  onPinDoc?: (id: string) => void;
  /** A tab dropped here from the other group's strip; `duplicate` is a Ctrl-drop. */
  onMoveTab?: (
    id: string,
    toGroup: GroupIndex,
    beforeId: string | null,
    duplicate: boolean,
  ) => void;
  /**
   * Re-dock the center (terminal/editor) panel between slots. When present, the tab-bar
   * background itself is the drag surface — dragging an empty area of the bar moves the
   * panel; dragging a tab still does the intra-bar reorder (tabs own their own drag).
   */
  moveGrip?: { onDragStart: () => void; onDragEnd: () => void };
  /** The tab a background open just touched; cued briefly (spec 2026-09-22-middle-click-new-tab §3). */
  flashTabId?: string | null;
  /** Per-path auto-save status, for the conflict marker. Passed in rather than read from the
   *  save store here, which would pull Monaco into the tab strip. */
  saveStatuses?: ReadonlyMap<string, FileSaveStatus>;
}) {
  const [insertion, setInsertion] = useState<number | null>(null);
  const dirty = useDirtySet();
  const terminalRef = useFocusTargetRef<HTMLButtonElement>(terminalFocusKey);
  const saves = saveStatuses;

  // The scrollable strip (not the outer wrapper) — for horizontal-on-vertical-wheel and
  // scroll-active-tab-into-view.
  const { settings } = useSettings();
  const saveCombo = comboHint('save', settings.shortcuts);
  const stripRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  useSurface(wrapRef, {
    ...groupTab(
      group,
      () => stripRef.current?.querySelector('.tab--active, .tab--current') ?? null,
    ),
    // Selecting and moving tabs resize nothing, so the engine has to be told.
    shows: [activeId, ...docs.map((d) => d.id)].join('\n'),
  });
  useSlidingStrip(stripRef, '[data-tabid]');
  const markRef = useRef<HTMLSpanElement>(null);
  useTraveller(markRef, showTerminal && terminalAgent ? markOf(agentRow(terminalAgent)) : null);

  // An effect, so the focus lands after the closed tab and its dialog have left the document.
  const [landOn, setLandOn] = useState<{ tabid: string } | null>(null);
  useEffect(() => {
    if (!landOn) return;
    stripRef.current
      ?.querySelector<HTMLElement>(`[data-tabid="${CSS.escape(landOn.tabid)}"]`)
      ?.focus();
  }, [landOn]);
  const closeByKey = async (id: string, index: number) => {
    const neighbour = docs[index + 1] ?? docs[index - 1];
    const closed = await onClose(id, true);
    if (closed === false) setLandOn({ tabid: id });
    else if (neighbour) setLandOn({ tabid: neighbour.id });
  };

  const [dropdownMenu, setDropdownMenu] = useState<MenuState | null>(null);
  const dropdownTriggerRef = useRef<HTMLButtonElement>(null);
  // Whether the menu was open at the trigger's last mousedown, so menuToggleIntent can
  // decide open vs. stay-closed.
  const wasOpenRef = useRef(false);

  // The chevron renders ONLY when the strip overflows (no permanent box when all fits).
  const [hasOverflow, setHasOverflow] = useState(false);

  const scrollTabIntoView = useCallback((tabid: string) => {
    const tabEl = stripRef.current?.querySelector<HTMLElement>(
      `[data-tabid="${CSS.escape(tabid)}"]`,
    );
    tabEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  const measureOverflow = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    setHasOverflow(isStripOverflowing(el.scrollWidth, el.clientWidth));
  }, []);

  // Vertical wheel scrolls the strip horizontally.
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: true });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measureOverflow);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureOverflow]);

  // ResizeObserver fires on the strip's box, not on content reflow within a fixed-size
  // strip, so a tab opening/closing needs an explicit re-measure.
  // biome-ignore lint/correctness/useExhaustiveDependencies: docs/terminalLabel are intentional re-measure triggers; the effect reads the DOM, not these values.
  useEffect(() => {
    measureOverflow();
  }, [docs, terminalLabel, measureOverflow]);

  // A background open must never scroll the strip (spec §4), so a cued tab that is scrolled out
  // of view cues the overflow chevron instead.
  const [flashClipped, setFlashClipped] = useState(false);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || flashTabId === null) {
      setFlashClipped(false);
      return;
    }
    const tabEl = strip.querySelector<HTMLElement>(`[data-tabid="${CSS.escape(flashTabId)}"]`);
    if (!tabEl) {
      setFlashClipped(false);
      return;
    }
    const s = strip.getBoundingClientRect();
    const t = tabEl.getBoundingClientRect();
    setFlashClipped(t.left < s.left || t.right > s.right);
  }, [flashTabId]);
  const flashTab = flashTabId !== null && !flashClipped ? flashTabId : null;

  // `null` is the terminal/agent tab; resolve every kind to its data-tabid.
  useEffect(() => {
    if (!stripRef.current) return;
    scrollTabIntoView(scrollTargetTabId(activeId));
  }, [activeId, scrollTabIntoView]);

  const openDropdown = useCallback(() => {
    const btn = dropdownTriggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    // Give React a tick to commit the active-tab change, then scroll it into view.
    const selectAndScroll = (id: string | null) => {
      onSelect(id);
      setTimeout(() => scrollTabIntoView(scrollTargetTabId(id)), 0);
    };
    const terminalItem = {
      label: terminalLabel,
      icon:
        activeId === null ? <IconCheck size={14} /> : <ProgramMark icon={terminalIcon} size={14} />,
      onClick: () => selectAndScroll(null),
    };
    const docItems = docs.map((d) => ({
      label: previewIds.has(d.id) ? `${d.title} (preview)` : d.title,
      title: d.path,
      icon:
        activeId === d.id ? (
          <IconCheck size={14} />
        ) : conflictOf(d, saves) ? (
          <span
            className="tab__conflict tab__conflict--inline"
            role="img"
            aria-label={AUTO_SAVE_COPY.tabConflict(settings.autoSave)}
          >
            <IconWarning size={12} />
          </span>
        ) : isDocDirty(d, dirty) ? (
          <span className="tab__dirty tab__dirty--inline" aria-label="Unsaved" />
        ) : undefined,
      onClick: () => selectAndScroll(d.id),
    }));
    setDropdownMenu({
      x: rect.right,
      y: rect.bottom + 2,
      items: showTerminal ? [terminalItem, ...docItems] : docItems,
    });
  }, [
    settings.autoSave,
    showTerminal,
    docs,
    activeId,
    previewIds,
    dirty,
    saves,
    terminalLabel,
    terminalIcon,
    onSelect,
    scrollTabIntoView,
  ]);

  const activeClass = groupActive ? 'tab--active' : 'tab--current';

  const tabInsertionAt = (e: React.DragEvent) =>
    (e.target as Element).closest('.tabbar__tabs, .tabbar__tail')
      ? pointerInsertionIndex(e, '.tabbar__tabs > [data-tabid]')
      : null;
  const onTabDragOver = (e: React.DragEvent) => {
    const drag = tabDragOf(e);
    if (!drag) return;
    const index = tabInsertionAt(e);
    if (index === null) {
      setInsertion(null);
      return;
    }
    acceptTabDrop(e);
    const source = drag.group === group ? docs.findIndex((d) => d.id === drag.id) : -1;
    setInsertion(isUnchangedInsertion(source, index) ? null : index);
  };
  const dropTab = (e: React.DragEvent) => {
    const drag = tabDragOf(e);
    if (!drag) return;
    const index = tabInsertionAt(e);
    if (index === null) return;
    e.preventDefault();
    const beforeId = docs[index]?.id ?? null;
    if (drag.group === group) {
      const hovered = (e.target as Element).closest('[data-tabid]');
      if (hovered?.getAttribute('data-tabid') !== drag.id) onReorder?.(drag.id, beforeId);
    } else {
      onMoveTab?.(drag.id, group, beforeId, e.ctrlKey);
    }
    endTabDrag();
    setInsertion(null);
  };

  // The group's body squares the corner the first tab joins. Not `:has()` (has-cost.test.ts).
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    wrap
      ?.closest('.editor-group')
      ?.toggleAttribute('data-first-tab-on', !!wrap.querySelector(FIRST_TAB_ON));
  });
  useLayoutEffect(() => {
    const group = wrapRef.current?.closest('.editor-group');
    return () => group?.removeAttribute('data-first-tab-on');
  }, []);
  return (
    <div ref={wrapRef} className="tabbar-wrap">
      <div
        ref={stripRef}
        className="tabbar"
        onDragOver={onTabDragOver}
        onDragLeave={(e) => {
          if (leftDropTarget(e)) setInsertion(null);
        }}
        onDrop={dropTab}
        onContextMenu={
          onStripContextMenu
            ? (e) => {
                if ((e.target as Element).closest('[data-tabid]')) return;
                onStripContextMenu(e);
              }
            : undefined
        }
        draggable={!!moveGrip}
        onDragStart={
          moveGrip
            ? (e) => {
                if (!isPanelDragTarget(e.target as Element, e.currentTarget)) return;
                e.dataTransfer.effectAllowed = 'move';
                moveGrip.onDragStart();
              }
            : undefined
        }
        onDragEnd={moveGrip?.onDragEnd}
      >
        {showTerminal && (
          <button
            ref={terminalRef}
            type="button"
            aria-pressed={activeId === null}
            data-tabid={TERMINAL_TABID}
            className={`tab ${activeId === null ? activeClass : ''}`}
            onClick={() => onSelect(null)}
            {...middleClickProps(null)}
            onContextMenu={onTerminalTabContextMenu}
          >
            <span ref={markRef} className="tab__spark">
              {terminalState ? (
                <LiveMark icon={terminalIcon} state={terminalState} size={18} label="" />
              ) : (
                <ProgramMark icon={terminalIcon} size={18} />
              )}
            </span>
            <span>{terminalLabel}</span>
          </button>
        )}
        {/* see split-editor spec §9 (amended): the Terminal is a button beside the tablist */}
        <div
          className="tabbar__tabs"
          role={docs.length > 0 ? 'tablist' : undefined}
          aria-label={docs.length > 0 ? SPLIT_COPY.tablistLabel(group) : undefined}
        >
          {docs.map((d, index) => (
            <div
              key={d.id}
              data-tabid={d.id}
              data-reorder-edge={insertionEdge(insertion, index, docs.length)}
              role="tab"
              tabIndex={0}
              aria-selected={activeId === d.id}
              // Preview is italic and unsaved is a dot; the name says both (WCAG 1.4.1).
              aria-label={tabName(
                d.title,
                previewIds.has(d.id),
                conflictOf(d, saves)
                  ? AUTO_SAVE_COPY.tabConflict(settings.autoSave)
                  : isDocDirty(d, dirty) && 'unsaved',
              )}
              aria-keyshortcuts="Delete"
              className={`tab ${activeId === d.id ? activeClass : ''} ${isDocDirty(d, dirty) ? 'tab--dirty' : ''} ${previewIds.has(d.id) ? 'tab--preview' : ''} ${flashTab === d.id ? 'tab--flash' : ''}`}
              onClick={() => onSelect(d.id)}
              // Middle-click closes the tab (VS Code parity), routing through the same
              // unsaved-changes path as the × button. `auxclick` (down+up on the element)
              // gives WCAG-2.5.2 up-event semantics; the Terminal tab has no close action (D7). The
              // helper's mousedown suppression is what keeps it working on an overflowing strip.
              {...middleClickProps(() => onClose(d.id))}
              onDoubleClick={() => {
                if (previewIds.has(d.id)) onPinDoc?.(d.id);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(d.id);
                } else if (e.key === 'Delete') {
                  e.preventDefault();
                  void closeByKey(d.id, index);
                }
              }}
              onContextMenu={onTabContextMenu ? (e) => onTabContextMenu(e, d) : undefined}
              draggable={!!onReorder}
              onDragStart={(e) => {
                beginTabDrag({ id: d.id, group, terminalPath: tabTerminalPath(d) }, e.dataTransfer);
                if (d.kind === 'file') {
                  stampFileDrag(e.dataTransfer, d.path, { download: true, terminal: false });
                }
                // Copy is the in-app Ctrl duplicate, and the only effect an OS drop target accepts
                // for a file's drag-out; 'move' alone would refuse both.
                e.dataTransfer.effectAllowed =
                  splitBehavior(d.kind) === 'duplicate' ? 'copyMove' : 'move';
                liftGhost(e, e.currentTarget);
              }}
              onDragEnd={() => {
                endTabDrag();
                setInsertion(null);
              }}
            >
              {d.kind === 'diff' && <IconBranch size={12} className="tab__spark" />}
              {d.kind === 'commit-diff' && <IconBranch size={12} className="tab__spark" />}
              {d.kind === 'review' && <IconReview size={12} className="tab__spark" />}
              <span>{d.title}</span>
              {conflictOf(d, saves) ? (
                <span
                  className="tab__conflict"
                  role="img"
                  aria-label={AUTO_SAVE_COPY.tabConflict(settings.autoSave)}
                  title={AUTO_SAVE_COPY.tabConflict(settings.autoSave)}
                >
                  <IconWarning size={12} />
                </span>
              ) : (
                isDocDirty(d, dirty) && (
                  // A tab may hold no control (ARIA), so these two are for the pointer: the
                  // keyboard has the save shortcut and Delete.
                  <span
                    className="tab__dirty"
                    aria-hidden="true"
                    title={saveCombo ? `Unsaved changes — ${saveCombo} to save` : 'Unsaved changes'}
                    onClick={(e) => {
                      e.stopPropagation();
                      saveDocByPath(d.path);
                    }}
                  />
                )
              )}
              <i
                className="tab__close"
                aria-hidden="true"
                title="Close tab"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(d.id);
                }}
              >
                <IconClose size={12} />
              </i>
            </div>
          ))}
        </div>
        {/* Trailing drop zone: fills the remaining strip width so a drop past the last
            tab (→ end) reaches the rightmost slot (R5.6). Inert unless a tab drag is live. */}
        {onReorder && (
          <div
            className="tabbar__tail"
            data-reorder-edge={insertion === 0 && docs.length === 0 ? 'before' : undefined}
          />
        )}
      </div>

      {/* Outside the scrollable strip so its width is reserved and the strip clips tabs
          BEFORE the chevron column. Rendered only when the strip overflows. */}
      {hasOverflow && (
        <button
          ref={dropdownTriggerRef}
          className={`tabbar__overflow-btn${flashClipped ? ' tabbar__overflow-btn--flash' : ''}`}
          title="Open editors"
          aria-label="Show all open editors"
          onMouseDown={() => {
            wasOpenRef.current = dropdownMenu !== null;
          }}
          onClick={() => {
            if (menuToggleIntent(wasOpenRef.current) === 'open') {
              openDropdown();
            }
          }}
        >
          <IconChevronDown size={13} />
        </button>
      )}

      {trailing}

      <button
        type="button"
        className="tabbar__split"
        aria-label={SPLIT_COPY.splitButton}
        aria-disabled={split.disabledReason !== null || undefined}
        title={split.disabledReason ?? SPLIT_COPY.splitRight}
        onClick={() => {
          if (split.disabledReason === null) split.onSplit();
        }}
      >
        <IconSplit size={13} />
      </button>

      {dropdownMenu && (
        <ContextMenu
          menu={dropdownMenu}
          onClose={() => setDropdownMenu(null)}
          triggerRef={dropdownTriggerRef}
        />
      )}
    </div>
  );
}
