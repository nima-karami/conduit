// The renderer's side of the macOS menus: what main shows, and what a chosen item runs.
// See docs/specs/2026-12-18-mac-app.md §2.
import {
  MENU_COMMAND_IDS,
  type MenuCommand,
  type MenuCommandId,
  type MenuState,
} from '../src/contracts/mac-shell';
import type { AppSettings } from '../src/settings';
import { decideShortcut } from './decide-shortcut';
import { effectiveCombo, SHORTCUT_ACTIONS } from './shortcuts';
import { isDialogEntry, isEditorEntry, isTerminalEntry, isTypingEntry } from './typing-guard';

type Shortcuts = AppSettings['shortcuts'];
type HistoryCommand = 'undo' | 'redo';

const HISTORY_COMMANDS: readonly MenuCommandId[] = ['undo', 'redo'];

function comboOf(id: string, shortcuts: Shortcuts): string {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === id);
  return action ? effectiveCombo(action, shortcuts) : '';
}

/** Undo has nothing of its own here, and reaching past it would undo a file operation unseen. */
function hasNoHistory(focused: Element | null): boolean {
  return isTerminalEntry(focused) || (isDialogEntry(focused) && !isTypingEntry(focused));
}

export function menuStateOf(o: {
  shortcuts: Shortcuts;
  unavailable: Partial<Record<MenuCommandId, boolean>>;
  focused: Element | null;
}): MenuState {
  const combos: MenuState['combos'] = { newWindow: comboOf('newWindow', o.shortcuts) };
  for (const id of MENU_COMMAND_IDS) combos[id] = comboOf(id, o.shortcuts);
  const noHistory = hasNoHistory(o.focused);
  return {
    combos,
    disabled: MENU_COMMAND_IDS.filter(
      (id) => o.unavailable[id] === true || (noHistory && HISTORY_COMMANDS.includes(id)),
    ),
  };
}

/** Posts a state only when it differs from the last one, so callers may report on every render. */
export function createMenuReporter(post: (state: MenuState) => void): (state: MenuState) => void {
  let last = '';
  return (state) => {
    const next = JSON.stringify(state);
    if (next === last) return;
    last = next;
    post(state);
  };
}

export function runMenuCommand(
  { command, byKey }: MenuCommand,
  o: {
    shortcuts: Shortcuts;
    focused: Element | null;
    run: (command: MenuCommand['command']) => void;
  },
): void {
  if (byKey && command !== 'openAbout' && command !== 'openReleaseNotes') {
    const combo = comboOf(command, o.shortcuts);
    const mods = combo.split('+').slice(0, -1);
    const inEditor = isEditorEntry(o.focused);
    const allowed = decideShortcut(
      {
        inTerminal: isTerminalEntry(o.focused),
        mac: true,
        macCommand: mods.includes('Mod') && !mods.includes('Ctrl'),
        inEditor,
        inFormField: !inEditor && isTypingEntry(o.focused),
        inDialog: isDialogEntry(o.focused),
        // The menu only gets a key the page left alone (plan P3).
        defaultPrevented: false,
        combo,
      },
      command,
    );
    if (!allowed) return;
  }
  o.run(command);
}

/** The part of a Monaco editor undo needs. */
export interface HistoryEditor {
  hasTextFocus(): boolean;
  trigger(source: string, handlerId: string, payload: unknown): void;
}

type GuestHistory = Element & Record<HistoryCommand, () => void>;

const isGuest = (el: Element | null): el is GuestHistory => el?.tagName.toLowerCase() === 'webview';

/** Undo or redo in whatever has focus, else in the file explorer. */
export function runHistoryCommand(
  command: HistoryCommand,
  o: { focused: Element | null; editors: readonly HistoryEditor[]; explorer: () => void },
): void {
  if (hasNoHistory(o.focused)) return;
  const editor = o.editors.find((e) => e.hasTextFocus());
  if (editor) editor.trigger('menu', command, null);
  else if (isGuest(o.focused)) o.focused[command]();
  // execCommand is the only way to reach a field's own undo stack.
  else if (isTypingEntry(o.focused)) document.execCommand(command);
  else o.explorer();
}

/** On a Mac, with no tab to close, the window closes through its usual guard. */
export function closeTabOrWindow(o: {
  activeId: string | null;
  mac: boolean;
  closeTab: (id: string) => void;
  closeWindow: () => void;
}): void {
  if (o.activeId) o.closeTab(o.activeId);
  else if (o.mac) o.closeWindow();
}

/**
 * Serves the Edit menu's Paste and Select All in a terminal. The system roles act on xterm's hidden
 * textarea: Paste would skip our image and file handling, and Select All reaches the page only as a
 * selectstart on that empty textarea.
 */
export function serveTerminalEditMenu(
  host: HTMLElement,
  o: { paste: () => void; selectAll: () => void },
): () => void {
  const serve = (run: () => void) => (e: Event) => {
    if (!(e.target instanceof Element) || !isTerminalEntry(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  };
  const onPaste = serve(o.paste);
  const onSelectStart = serve(o.selectAll);
  host.addEventListener('paste', onPaste, true);
  host.addEventListener('selectstart', onSelectStart, true);
  return () => {
    host.removeEventListener('paste', onPaste, true);
    host.removeEventListener('selectstart', onSelectStart, true);
  };
}
