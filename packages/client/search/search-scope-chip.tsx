import type { SearchScope } from '@conduit/workspace/workbench/search-scope';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useRef,
  useState,
} from 'react';
import { ContextMenu, type MenuItem, type MenuState } from '../components/context-menu';
import { IconCheck, IconChevronDown, IconFolder } from '../icons';
import { anchorPopover } from '../workbench/menu-position';
import { menuToggleIntent } from '../workbench/menu-toggle';

// Spec docs/specs/2026-10-16-multi-repo-tracking.md §8–§9. No tracked set exists (parked, §6),
// so the default scope is every repo the session found — named for what it is.
const STR = {
  tracked: 'All repos',
  trackedTitle:
    "Each repo's files as git lists them, plus files outside any repo. Gitignored files are left out.",
  repo: 'This repo',
  repoTitle: 'Only the active repo',
  noRepoTitle: 'No active repo in this session',
  everything: 'Everything (may be slow)',
  everythingTitle:
    'Every file under the folder, gitignored ones too (not node_modules, dist, build or other generated folders), up to 20,000 files',
  aria: (label: string) => `Search scope: ${label}`,
};

export interface SearchScopeChipProps {
  scope: SearchScope;
  /** Active repo display name; undefined disables "This repo". */
  repoLabel: string | undefined;
  onPick: (scope: SearchScope) => void;
}

function labelOf(scope: SearchScope, repoLabel: string | undefined): string {
  if (scope === 'repo') return repoLabel ?? STR.repo;
  return scope === 'everything' ? STR.everything : STR.tracked;
}

function titleOf(scope: SearchScope): string {
  if (scope === 'repo') return STR.repoTitle;
  return scope === 'everything' ? STR.everythingTitle : STR.trackedTitle;
}

export function SearchScopeChip({ scope, repoLabel, onPick }: SearchScopeChipProps) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [maxWidth, setMaxWidth] = useState<number | undefined>(undefined);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  const open = useCallback(
    (trigger: HTMLElement, keyboard: boolean) => {
      const anchor = trigger.getBoundingClientRect();
      // Kept inside the search pane: from the chip's start to the pane's trailing edge.
      const pane = trigger.closest('.search')?.getBoundingClientRect();
      setMaxWidth(pane ? pane.right - anchor.left : undefined);
      const at = anchorPopover(
        anchor,
        { width: 0, height: 0 },
        {
          align: 'start',
          side: 'below',
          gap: 4,
        },
      );
      // Every row reserves the check column, so labels line up whichever row is checked.
      const item = (
        value: SearchScope,
        label: string,
        title: string,
        opts: { detail?: string; disabled?: boolean } = {},
      ): MenuItem => ({
        label,
        ...(opts.detail !== undefined ? { detail: opts.detail } : {}),
        key: value,
        radio: true,
        checked: scope === value,
        icon:
          scope === value ? <IconCheck size={13} /> : <span className="gh__reffilter-checkpad" />,
        title,
        disabled: opts.disabled ?? false,
        onClick: () => onPick(value),
      });
      setMenu({
        x: at.x,
        y: at.y,
        keyboard,
        items: [
          item('tracked', STR.tracked, STR.trackedTitle),
          repoLabel === undefined
            ? item('repo', STR.repo, STR.noRepoTitle, { disabled: true })
            : item('repo', STR.repo, STR.repoTitle, { detail: repoLabel }),
          item('everything', STR.everything, STR.everythingTitle),
        ],
      });
    },
    [scope, repoLabel, onPick],
  );

  const onClick = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>) => {
      const wasOpen = wasOpenRef.current;
      // A keyboard click has no mousedown to refresh this, so a stale `true` would eat it.
      wasOpenRef.current = false;
      if (menuToggleIntent(wasOpen) === 'close') {
        setMenu(null);
        return;
      }
      open(e.currentTarget, e.detail === 0);
    },
    [open],
  );

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== 'ArrowDown' || menu) return;
      e.preventDefault();
      open(e.currentTarget, true);
    },
    [open, menu],
  );

  const closeMenu = useCallback(() => {
    setMenu(null);
    chipRef.current?.focus();
  }, []);

  const label = labelOf(scope, repoLabel);
  return (
    <>
      <button
        ref={chipRef}
        type="button"
        className="gh__reffilter search__scopechip"
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        aria-label={STR.aria(label)}
        title={titleOf(scope)}
        onMouseDown={() => {
          wasOpenRef.current = menu !== null;
        }}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <IconFolder size={13} className="gh__reffilter-icon" />
        <span className="gh__reffilter-label">{label}</span>
        <IconChevronDown size={13} className="gh__reffilter-caret" />
      </button>
      {menu && (
        <ContextMenu menu={menu} onClose={closeMenu} triggerRef={chipRef} maxWidth={maxWidth} />
      )}
    </>
  );
}
