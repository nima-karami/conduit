import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import type { MenuItem } from '../components/context-menu';
import type { FolderSectionModel } from '../sessions/session-sections';
import { platformWords } from '../workbench/platform-words';

const STR = {
  makeHome: 'Make home',
  notFound: 'Folder not found',
  copyPath: 'Copy path',
  remove: 'Remove from session',
  addFolder: 'Add folder…',
};

export interface FolderMenuHandlers {
  makeHome?: () => void;
  reveal?: () => void;
  copyPath(): void;
  remove(): void;
  /** Absent where folders cannot be added. */
  addFolder?: () => void;
}

/** The `···` menu of one Files-tab folder bar (mf-files spec §2.4). Home is never removable. */
export function buildFolderMenuItems(
  section: FolderSectionModel,
  h: FolderMenuHandlers,
  platform: HostPlatform,
): MenuItem[] {
  const common: MenuItem[] = [
    ...(h.reveal ? [{ label: platformWords(platform).reveal, onClick: h.reveal }] : []),
    { label: STR.copyPath, onClick: h.copyPath },
    ...(h.addFolder ? [{ label: STR.addFolder, onClick: h.addFolder }] : []),
  ];
  if (section.kind === 'home') return common;
  return [
    ...(h.makeHome
      ? [
          {
            label: STR.makeHome,
            onClick: h.makeHome,
            ...(section.missing ? { disabled: true, title: STR.notFound } : {}),
          },
        ]
      : []),
    ...common,
    { label: STR.remove, onClick: h.remove, danger: true, separatorBefore: true },
  ];
}
