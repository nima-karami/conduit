import { MD_EDIT_COPY } from './md-edit-copy';

export interface MarkdownMenuContext {
  hasSelection: boolean;
  editable?: boolean;
}

export type MarkdownMenuAction = 'cut' | 'copy' | 'paste' | 'pastePlain' | 'selectAll';

export interface MarkdownMenuItemSpec {
  id: string;
  label: string;
  action: MarkdownMenuAction;
  disabled?: boolean;
  separatorBefore?: boolean;
}

export function buildMarkdownMenuItems(ctx: MarkdownMenuContext): MarkdownMenuItemSpec[] {
  const items: MarkdownMenuItemSpec[] = [];
  if (ctx.editable) {
    items.push({
      id: 'cut',
      label: MD_EDIT_COPY.menuCut,
      action: 'cut',
      disabled: !ctx.hasSelection,
    });
  }
  items.push({
    id: 'copy',
    label: MD_EDIT_COPY.menuCopy,
    action: 'copy',
    disabled: !ctx.hasSelection,
  });
  if (ctx.editable) {
    items.push(
      { id: 'paste', label: MD_EDIT_COPY.menuPaste, action: 'paste' },
      { id: 'pastePlain', label: MD_EDIT_COPY.menuPastePlain, action: 'pastePlain' },
    );
  }
  items.push({
    id: 'selectAll',
    label: MD_EDIT_COPY.menuSelectAll,
    action: 'selectAll',
    separatorBefore: true,
  });
  return items;
}
