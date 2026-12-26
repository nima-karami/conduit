/** The Markdown editors on the page. Apart from their code, so the menus can ask before it loads. */
export interface ProseView {
  readonly editable: boolean;
  history(command: 'undo' | 'redo'): void;
}

export const proseViews = new WeakMap<Element, ProseView>();

export function proseViewOf(target: Element | null) {
  if (!target) return undefined;
  const direct = proseViews.get(target);
  if (direct) return direct;
  if (!target.matches?.('[data-markdown-task]')) {
    if (
      !target.closest?.('.planflow__canvas') ||
      target.closest(
        'input, textarea, select, .monaco-editor, [contenteditable="true"]:not(.ProseMirror)',
      )
    )
      return undefined;
  }
  const root = target.closest('.ProseMirror');
  return root ? proseViews.get(root) : undefined;
}

export function hasProseHistory(target: Element | null) {
  return !!proseViewOf(target);
}

// Chromium's editing history has no record of transactions such as moving a block.
export function runProseHistory(target: Element | null, command: 'undo' | 'redo'): boolean {
  const view = proseViewOf(target);
  if (!view) return false;
  if (view.editable) view.history(command);
  return true;
}
