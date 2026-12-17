// Pure precedence decision for the app shortcut dispatcher — app shortcuts are a fallback
// behind the terminal and editor. See docs/specs/archive/2026-07-03-shortcut-precedence-and-editable-nav.md §1.

import { isComboAllowedWhileTyping, isEditorEntry, isTypingEntry } from './typing-guard';

export interface ShortcutContext {
  inTerminal: boolean;
  macCommand?: boolean;
  // Part of the context for completeness; the editor-consumed case is handled by
  // defaultPrevented (the editor marks keys it binds), so no rule branches on inEditor.
  inEditor: boolean;
  inFormField: boolean;
  defaultPrevented: boolean;
  combo: string;
}

export function shortcutFocusContext(
  target: Element | null,
): Pick<ShortcutContext, 'inEditor' | 'inFormField'> {
  // ProseMirror consumes its own bindings before the app's bubble-phase shortcut handler.
  const inEditor =
    isEditorEntry(target) || !!target?.classList?.contains('markdown-editor__content');
  return { inEditor, inFormField: !inEditor && isTypingEntry(target) };
}

const TERMINAL_COMMAND_ACTIONS = new Set([
  'openGlobalSearch',
  'navNextTab',
  'navPrevTab',
  'navPrevTabPage',
  'navNextTabPage',
  'navGoToTab',
]);

/** Whether an app shortcut action should fire given the current focus context. */
export function decideShortcut(ctx: ShortcutContext, actionId: string): boolean {
  if (ctx.inTerminal) {
    // Command bindings can navigate the app without taking Control chords from the PTY.
    return (
      actionId === 'navFocusTerminal' ||
      (ctx.macCommand === true && TERMINAL_COMMAND_ACTIONS.has(actionId))
    );
  }
  if (ctx.defaultPrevented) return false;
  if (ctx.inFormField) return isComboAllowedWhileTyping(ctx.combo);
  return true;
}
