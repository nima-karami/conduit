import type { RepoInfo } from '@conduit/workspace/repo-scan';
import type { GitInfo } from '@conduit/workspace/types';
import { useEffect, useRef, useState } from 'react';
import { post, subscribe } from '../bridge';
import { Popover } from '../components/popover';
import { IconBranch, IconChevronDown, IconHistory, IconWorktree } from '../icons';
import { useSurface } from '../motion/surfaces';
import { pushToast } from '../overlays/toast-store';
import { BarOutline, barMenuSurface } from '../shell/bar-menu';
import type { Rect } from '../workbench/menu-position';
import { menuToggleIntent } from '../workbench/menu-toggle';
import {
  acceptsRepoResult,
  branchChipModel,
  chipWorktreeSegment,
  switchOutcome,
} from './branch-chip-model';
import { BranchSwitcherList } from './branch-switcher-menu';

const STR = {
  unknown: '…',
  none: 'no git info',
  noneTitle: "Couldn't read this repo's git state",
  noneName: 'No git info. View history',
  uncommitted: 'Uncommitted changes',
  menu: (name: string) => `Branch menu for ${name}`,
  viewHistory: 'View history',
  switchBranch: 'Switch branch',
} as const;

/** The outer span has a zero min-content so a squeezed chip floors at its glyphs, not its text;
 *  the inner one ellipsizes. Every piece of chip text goes through it, or its width joins the
 *  floor (engine review r4). */
function ChipLabel({
  children,
  className = 'branch-chip__label',
  dir,
}: {
  children: React.ReactNode;
  className?: string;
  dir?: 'ltr';
}) {
  return (
    <span className={`branch-chip__shrink ${className}`} dir={dir}>
      <span className="branch-chip__text">{children}</span>
    </span>
  );
}

/** `.branch-chip-menu`'s width, to know what is left of the bar beside it. */
const MENU_WIDTH = 260;

export interface BranchChipProps {
  sessionId: string;
  repo: RepoInfo;
  /** The label of the repo head the chip sits in. */
  headName: string;
  git: GitInfo | undefined;
  onViewHistory: (root: string) => void;
  onSwitched: () => void;
  onActivate: () => void;
  /** The bottom bar's button: its menu opens upward. */
  inBar?: boolean;
}

export function BranchChip({
  sessionId,
  repo,
  headName,
  git,
  onViewHistory,
  onSwitched,
  onActivate,
  inBar = false,
}: BranchChipProps) {
  const model = branchChipModel(git);
  /** `bar` where the menu grows out of the bottom bar: how much of the bar is left beside it. */
  const [anchor, setAnchor] = useState<
    (Rect & { byMouse: boolean; bar?: { start: number; end: number; bottom: number } }) | null
  >(null);
  const [switching, setSwitching] = useState(false);
  const [announce, setAnnounce] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const historyRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);
  // Focus returns to the chip only for a keyboard open: a programmatic focus after a mouse
  // close reads as :focus-visible and leaves a ring painted at rest.
  const openedViaKeyboardRef = useRef(false);
  const everOpenRef = useRef(false);
  const requestedRef = useRef<string | null>(null);
  const open = anchor !== null;
  useSurface(
    menuRef,
    anchor?.bar ? barMenuSurface('branch', () => triggerRef.current, 'bottom') : null,
  );

  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type !== 'git:switchResult' || !acceptsRepoResult(msg, sessionId, repo.root)) return;
      const ref = requestedRef.current;
      if (ref === null) return;
      requestedRef.current = null;
      setSwitching(false);
      setAnchor(null);
      const outcome = switchOutcome(msg, ref);
      if ('announce' in outcome) {
        setAnnounce(outcome.announce);
        onSwitched();
      } else {
        setAnnounce(outcome.toast);
        pushToast({ message: outcome.toast, variant: outcome.variant });
      }
    });
  }, [sessionId, repo.root, onSwitched]);

  useEffect(() => {
    if (open) {
      everOpenRef.current = true;
      if (!menuRef.current?.contains(document.activeElement)) historyRef.current?.focus();
      return;
    }
    if (everOpenRef.current && openedViaKeyboardRef.current) triggerRef.current?.focus();
    everOpenRef.current = false;
  }, [open]);

  const close = () => setAnchor(null);

  const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    onActivate();
    const viaKeyboard = e.detail === 0;
    const wasOpen = viaKeyboard ? open : wasOpenRef.current;
    if (menuToggleIntent(wasOpen) === 'close') {
      close();
      return;
    }
    openedViaKeyboardRef.current = viaKeyboard;
    const r = e.currentTarget.getBoundingClientRect();
    const bar = inBar ? triggerRef.current?.closest('.statusbar')?.getBoundingClientRect() : null;
    setAnchor(
      bar
        ? {
            byMouse: !viaKeyboard,
            left: r.left,
            right: r.right,
            top: bar.top,
            bottom: bar.bottom,
            bar: {
              start: r.left - bar.left,
              end: bar.right - r.left - MENU_WIDTH,
              bottom: window.innerHeight - bar.top,
            },
          }
        : { byMouse: !viaKeyboard, left: r.left, right: r.right, top: r.top, bottom: r.bottom },
    );
  };

  const onSelect = (ref: string) => {
    requestedRef.current = ref;
    setSwitching(true);
    post({ type: 'git:switch', sessionId, repoRoot: repo.root, target: { kind: 'branch', ref } });
  };

  const focusFilter = () =>
    menuRef.current?.querySelector<HTMLInputElement>('.git-branch-menu__filter')?.focus();

  const ready = model.state === 'ready' ? model : null;
  // The bottom bar names the worktree in an item of its own.
  const inWorktree = !inBar && ready?.worktree !== undefined;
  const worktree = inBar ? undefined : chipWorktreeSegment(ready?.worktree, headName);
  const name =
    model.state === 'ready'
      ? model.accessibleName
      : model.state === 'none'
        ? STR.noneName
        : STR.unknown;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`branch-chip${ready ? '' : ' branch-chip--muted'}${
          ready?.kind === 'detached' ? ' branch-chip--detached' : ''
        }${inBar ? ' branch-chip--bar' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={name}
        title={ready ? ready.text : model.state === 'none' ? STR.noneTitle : undefined}
        disabled={model.state === 'unknown' || switching}
        onMouseDown={() => {
          wasOpenRef.current = open;
        }}
        onClick={onClick}
      >
        {ready ? (
          <>
            <span className="branch-chip__fit">
              <span className="branch-chip__main">
                {/* The glyph alone stays the worktree cue when the name segment is dropped (QA4). */}
                {inWorktree && (
                  <span className="branch-chip__worktree">
                    <IconWorktree size={12} className="branch-chip__glyph" />
                    {worktree && <ChipLabel dir="ltr">{worktree}</ChipLabel>}
                    {worktree && <ChipLabel className="branch-chip__sep">/</ChipLabel>}
                  </span>
                )}
                <span className="branch-chip__ref">
                  {ready.opLabel && (
                    <ChipLabel className="branch-chip__op">{ready.opLabel}</ChipLabel>
                  )}
                  <IconBranch size={12} className="branch-chip__glyph" />
                  <ChipLabel className="branch-chip__label branch-chip__ref-label" dir="ltr">
                    {ready.text}
                  </ChipLabel>
                </span>
              </span>
              {ready.tag && <ChipLabel className="branch-chip__tag">{ready.tag}</ChipLabel>}
            </span>
            {ready.dirty && (
              <span className="branch-chip__dirty" title={STR.uncommitted} aria-hidden />
            )}
          </>
        ) : (
          <ChipLabel className="branch-chip__status">
            {model.state === 'none' ? STR.none : STR.unknown}
          </ChipLabel>
        )}
        {model.state !== 'unknown' && (
          <IconChevronDown size={11} className="branch-chip__caret" aria-hidden />
        )}
      </button>
      <div className="branch-chip__live" role="status" aria-live="polite">
        {announce}
      </div>
      {anchor && (
        <Popover
          ref={menuRef}
          // Out of the bottom bar it registers itself, above.
          surface={anchor.bar ? null : undefined}
          anchor={anchor}
          align={inBar ? 'start' : 'end'}
          side={inBar ? 'above' : 'below'}
          gap={inBar ? 0 : 4}
          // A menu may not hold the filter box, so only the rows are menus.
          role="group"
          aria-label={STR.menu(repo.name)}
          className={`ctxmenu branch-chip-menu${anchor.bar ? ' bar-hung bar-hung--up' : ''}`}
          // Held by its lower edge, so a list that loads grows upward and stays joined.
          {...(anchor.bar && { style: { top: 'auto', bottom: anchor.bar.bottom } })}
          triggerRef={triggerRef}
          onClose={close}
        >
          {anchor.bar && <BarOutline side="up" start={anchor.bar.start} end={anchor.bar.end} />}
          <div role="menu" aria-label={STR.menu(repo.name)} className="menu-rows">
            <button
              ref={historyRef}
              type="button"
              role="menuitem"
              className="ctxmenu__item"
              onClick={() => {
                close();
                onViewHistory(repo.root);
              }}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowDown') return;
                e.preventDefault();
                focusFilter();
              }}
            >
              <span className="ctxmenu__icon">
                <IconHistory size={13} />
              </span>
              {STR.viewHistory}
            </button>
          </div>
          <div className="ctxmenu__sep" role="separator" />
          <span className="branch-chip-menu__label">{STR.switchBranch}</span>
          <BranchSwitcherList
            sessionId={sessionId}
            repoRoot={repo.root}
            switchable={!!ready?.switchable}
            switching={switching}
            onSelect={onSelect}
            openedByMouse={anchor.byMouse}
            onArrowUpFromFilter={() => historyRef.current?.focus()}
          />
        </Popover>
      )}
    </>
  );
}
