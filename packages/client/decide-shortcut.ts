// Pure precedence decision for the app shortcut dispatcher — app shortcuts are a fallback
// behind the terminal and editor. See docs/specs/archive/2026-07-03-shortcut-precedence-and-editable-nav.md §1.

import {
  isComboAllowedWhileTyping,
  isEditorEntry,
  isMacTextEditCombo,
  isTypingEntry,
} from './typing-guard';

export interface ShortcutContext {
  inTerminal: boolean;
  /** Running on macOS, where the mac-app spec §2 focus table applies. */
  mac?: boolean;
  /** On macOS, the chord is a Command chord without Control. */
  macCommand?: boolean;
  // Editors get the first chance to consume bindings before the app handles the rest.
  inEditor: boolean;
  inFormField: boolean;
  /** Focus is in a dialog. Reported on macOS only. */
  inDialog?: boolean;
  defaultPrevented: boolean;
  combo: string;
}

const TAB_KEY_ACTIONS = new Set([
  'navNextTab',
  'navPrevTab',
  'navPrevTabPage',
  'navNextTabPage',
  'navGoToTab',
]);

// From a terminal these would silently undo a file move or delete.
const FILE_HISTORY_ACTIONS = new Set(['undo', 'redo']);

const MAC_FIELD_ACTIONS = new Set(['save', 'newWindow', 'openSettings', 'undo', 'redo']);

function runsInTerminal(ctx: ShortcutContext, actionId: string): boolean {
  if (actionId === 'navFocusTerminal') return true;
  if (ctx.macCommand) return !FILE_HISTORY_ACTIONS.has(actionId);
  return ctx.mac === true && TAB_KEY_ACTIONS.has(actionId) && ctx.combo.split('+').includes('Ctrl');
}

/** Whether an app shortcut action should fire given the current focus context. */
export function decideShortcut(ctx: ShortcutContext, actionId: string): boolean {
  if (ctx.inTerminal) return runsInTerminal(ctx, actionId);
  if (ctx.defaultPrevented) return false;
  if (ctx.inFormField && ctx.macCommand && isMacTextEditCombo(ctx.combo)) return false;
  if (ctx.inFormField || ctx.inDialog) {
    return (
      (ctx.macCommand === true && MAC_FIELD_ACTIONS.has(actionId)) ||
      isComboAllowedWhileTyping(ctx.combo)
    );
  }
  return true;
}

/** A held ⌘W would go on to close every tab and then the window, so only its first press counts. */
export function consumesRepeat(
  actionId: string,
  { mac, repeat }: { mac: boolean; repeat: boolean },
): boolean {
  return mac && repeat && actionId === 'closeTab';
}

export function shortcutFocusContext(
  target: Element | null,
): Pick<ShortcutContext, 'inEditor' | 'inFormField'> {
  // ProseMirror consumes its own bindings before the app's bubble-phase shortcut handler.
  const inEditor =
    isEditorEntry(target) || !!target?.classList?.contains('markdown-editor__content');
  return { inEditor, inFormField: !inEditor && isTypingEntry(target) };
}
