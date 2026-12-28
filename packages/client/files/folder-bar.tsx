import { useState } from 'react';
import type { MenuItem, MenuState } from '../components/context-menu';
import { hangOn } from '../components/menu-button';
import { IconFolder, IconMore, IconPlus } from '../icons';
import type { FolderSectionModel } from '../sessions/session-sections';
import { RepoTagPill } from '../source-control/repo-picker-menu';
import { fileNameOf } from './file-tree';
import { TreeChevron } from './tree-chevron';

export type FolderMenuPlace = Pick<MenuState, 'x' | 'y' | 'keyboard' | 'anchor' | 'trigger'>;

export interface FolderBarProps {
  section: FolderSectionModel;
  collapsed: boolean;
  treeId: string;
  /** The anchored dir in this section, or section.path. */
  createTarget: string;
  collapseRef: React.Ref<HTMLButtonElement>;
  onToggle: () => void;
  onRefresh: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  /** The button whose menu is open, this bar's "…" or any other. */
  openOn: Element | null;
  onCloseMenu: () => void;
  /** `first`: the bar's own actions, ahead of the folder's. */
  onMenu: (at: FolderMenuPlace, first: MenuItem[]) => void;
}

export function FolderBar({
  section,
  collapsed,
  treeId,
  createTarget,
  collapseRef,
  onToggle,
  onRefresh,
  onNewFile,
  onNewFolder,
  openOn,
  onCloseMenu,
  onMenu,
}: FolderBarProps) {
  const { label } = section;
  const [more, setMore] = useState<HTMLButtonElement | null>(null);
  const menuOpen = more !== null && openOn === more;
  const atRoot = createTarget === section.path;
  const newFile = atRoot
    ? `New file at root of ${label}`
    : `New file in ${fileNameOf(createTarget)}`;
  const newFolder = atRoot
    ? `New folder at root of ${label}`
    : `New folder in ${fileNameOf(createTarget)}`;
  const toggleLabel = `${collapsed ? 'Expand' : 'Collapse'} ${label}`;
  const openMenu = (at: FolderMenuPlace) =>
    onMenu(at, [
      { label: newFolder, onClick: onNewFolder },
      { label: `Refresh ${label}`, onClick: onRefresh },
    ]);
  // Shift+F10 / the Menu key on any bar button opens the folder menu (spec §9).
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
    const btn = (e.target as HTMLElement).closest('button');
    if (!btn) return;
    e.preventDefault();
    const r = btn.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom, keyboard: true });
  };
  return (
    <div
      className="treehead files__bar"
      onKeyDown={onKeyDown}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openMenu({ x: e.clientX, y: e.clientY, keyboard: false });
      }}
    >
      <button
        ref={collapseRef}
        type="button"
        className="iconbtn iconbtn--sm files__collapse"
        title={toggleLabel}
        aria-label={toggleLabel}
        aria-expanded={!collapsed}
        aria-controls={collapsed ? undefined : treeId}
        onClick={onToggle}
      >
        <TreeChevron open={!collapsed} />
      </button>
      <span className="files__root" title={section.path}>
        <IconFolder size={13} className="files__root-icon" />
        <bdi className="files__root-name" dir="auto">
          {section.name}
          {section.parentHint !== undefined && (
            <span className="files__root-hint"> — {section.parentHint}</span>
          )}
        </bdi>
        <RepoTagPill tag={section.kind} />
      </span>
      <button
        type="button"
        className="iconbtn iconbtn--sm"
        title={newFile}
        aria-label={newFile}
        onClick={onNewFile}
      >
        <IconPlus size={15} />
      </button>
      <button
        ref={setMore}
        type="button"
        className="iconbtn iconbtn--sm files__bar-more"
        title={`Folder actions for ${label}`}
        aria-label={`Folder actions for ${label}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(e) => {
          // The scroller's click closes any open menu; this one must survive its own click.
          e.stopPropagation();
          if (menuOpen) return onCloseMenu();
          // detail 0 = keyboard activation (Enter/Space) → start the menu highlighted.
          openMenu({ ...hangOn(e.currentTarget), keyboard: e.detail === 0 });
        }}
      >
        <IconMore size={14} />
      </button>
    </div>
  );
}
