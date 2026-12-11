import type { HostPlatform } from '../src/lsp-binary';
import { platformWords } from '../src/platform-words';
import type { MenuItem } from './components/context-menu';
import { IconCopy, IconExternal } from './icons';

interface ImageMenuActions {
  copyImage: () => void;
  copyPath: () => void;
  copyName: () => void;
  reveal?: () => void;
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
  if (actions.reveal) {
    items.push({
      label: platformWords(platform).reveal,
      icon: <IconExternal size={14} />,
      onClick: actions.reveal,
    });
  }
  return items;
}
