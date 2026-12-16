/** Markdown live editing copy in one place (docs/specs/2026-12-16-markdown-live-editing.md). */
export const MD_EDIT_COPY = {
  readOnlyNote: (reason: string) => `Read-only: ${reason}`,
  openSource: 'Open source',
  refused: (reason: string) => `Couldn't save this change: ${reason}`,
  undoLastChange: 'Undo last change',
  copyBlockText: 'Copy block text',
  updatedOnDisk: 'Updated on disk',
  menuCut: 'Cut',
  menuCopy: 'Copy',
  menuPaste: 'Paste',
  menuPastePlain: 'Paste as plain text',
  menuSelectAll: 'Select All',
};
