import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import type { MenuItem } from '../components/context-menu';
import { IconCopy, IconDownload, IconExternal } from '../icons';
import { platformWords } from '../workbench/platform-words';

interface ImageMenuActions {
  copyImage: () => void;
  copyPath: () => void;
  copyName: () => void;
  reveal?: () => void;
  download?: () => void;
}

export function buildImageViewerMenu(
  platform: HostPlatform,
  actions: ImageMenuActions,
): MenuItem[] {
  const items: MenuItem[] = [
    { label: 'Copy image', icon: <IconCopy size={14} />, onClick: actions.copyImage },
    {
      label: 'Copy path',
      icon: <IconCopy size={14} />,
      separatorBefore: true,
      onClick: actions.copyPath,
    },
    { label: 'Copy name', icon: <IconCopy size={14} />, onClick: actions.copyName },
  ];
  if (actions.download) {
    items.push({ label: 'Download', icon: <IconDownload size={14} />, onClick: actions.download });
  }
  if (actions.reveal) {
    items.push({
      label: platformWords(platform).reveal,
      icon: <IconExternal size={14} />,
      onClick: actions.reveal,
    });
  }
  return items;
}
