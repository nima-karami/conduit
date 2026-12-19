// The renderer's side of the macOS menus: what main shows, and what a chosen item runs.
// See docs/specs/2026-12-18-mac-app.md §2.
import { MENU_COMMAND_IDS, type MenuCommandId, type MenuState } from '../src/contracts/mac-shell';
import type { AppSettings } from '../src/settings';
import { decideShortcut } from './decide-shortcut';
import { effectiveCombo, MAC_SYSTEM_COMBOS, matchCombo, SHORTCUT_ACTIONS } from './shortcuts';
import {
  isDialogEntry,
  isEditorEntry,
  isMacTextEditCombo,
  isTerminalEntry,
  isTypingEntry,
} from './typing-guard';

type Shortcuts = AppSettings['shortcuts'];
type HistoryCommand = 'undo' | 'redo';

function comboOf(id: string, shortcuts: Shortcuts): string {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === id);
  return action ? effectiveCombo(action, shortcuts) : '';
}

const runsInField = (id: string, combo: string) =>
  decideShortcut(
    {
      inTerminal: false,
      mac: true,
      macCommand: !combo.split('+').includes('Ctrl'),
      inEditor: false,
      inFormField: true,
      defaultPrevented: false,
      combo,
    },
    id,
  );

/**
 * The key each command has in the menu. macOS runs the first item with a key, so a ⌘ key goes to one
 * command at most, and to none when a system item or a text field needs it. The page still runs
 * the others wherever the focus rules let it.
 */
function menuCombos(shortcuts: Shortcuts): MenuState['combos'] {
  const ids = [...MENU_COMMAND_IDS, 'newWindow'] as const;
  const bound = ids.map((id) => ({ id, combo: comboOf(id, shortcuts) }));
  const combos: MenuState['combos'] = {};
  for (const { id, combo } of bound) {
    const sharing = bound.filter((b) => b.combo === combo);
    const owner = sharing.find((b) => runsInField(b.id, combo)) ?? sharing[0];
    const free = !MAC_SYSTEM_COMBOS.has(combo) && !isMacTextEditCombo(combo);
    combos[id] = free && owner.id === id ? combo : '';
  }
  return combos;
}

type GuestHistory = Element & Record<HistoryCommand, () => void>;

const isGuest = (el: Element | null): el is GuestHistory => el?.tagName.toLowerCase() === 'webview';

type HistoryTarget = 'none' | 'field' | 'guest' | 'explorer';

/** What Undo acts on. 'none' is where reaching further would undo a file operation unseen. */
function historyTarget(focused: Element | null): HistoryTarget {
  if (isTerminalEntry(focused)) return 'none';
  if (isTypingEntry(focused)) return 'field';
  if (isDialogEntry(focused)) return 'none';
  return isGuest(focused) ? 'guest' : 'explorer';
}

export function menuStateOf(o: {
  shortcuts: Shortcuts;
  unavailable: Partial<Record<MenuCommandId, boolean>>;
  /** Whether the file explorer has an operation to undo or redo. */
  explorer: Record<HistoryCommand, boolean>;
  focused: Element | null;
}): MenuState {
  const target = historyTarget(o.focused);
  const cannot = (command: HistoryCommand) =>
    target === 'none' || (target === 'explorer' && !o.explorer[command]);
  const unavailable = { ...o.unavailable, undo: cannot('undo'), redo: cannot('redo') };
  return {
    combos: menuCombos(o.shortcuts),
    disabled: MENU_COMMAND_IDS.filter((id) => unavailable[id] === true),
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

/** A Cyrillic layout, or Option, types another character, yet macOS still matches the menu's key. */
function pressesCombo(e: KeyboardEvent, combo: string): boolean {
  if (matchCombo(e, combo)) return true;
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
  if (!letter || e.key.length !== 1 || e.key <= '~') return false;
  const { metaKey, ctrlKey, altKey, shiftKey } = e;
  return matchCombo({ key: letter, metaKey, ctrlKey, altKey, shiftKey }, combo);
}

function refusesMenuKey(e: KeyboardEvent, target: Element | null, shortcuts: Shortcuts): boolean {
  if (!e.metaKey) return false;
  const inEditor = isEditorEntry(target);
  const combos = menuCombos(shortcuts);
  return MENU_COMMAND_IDS.some((id) => {
    const combo = combos[id] ?? '';
    if (!pressesCombo(e, combo)) return false;
    return !decideShortcut(
      {
        inTerminal: isTerminalEntry(target),
        mac: true,
        macCommand: !e.ctrlKey,
        inEditor,
        inFormField: !inEditor && isTypingEntry(target),
        inDialog: isDialogEntry(target),
        defaultPrevented: false,
        combo,
      },
      id,
    );
  });
}

/**
 * Keeps the keys the focus rules refuse from the menu, so every command it sends was chosen in it.
 * Main can't tell the two apart: Electron reports any choice without a mouse button as a shortcut,
 * with the modifiers of whatever event came last.
 */
export function refuseMenuKeys(target: Window, shortcuts: () => Shortcuts): () => void {
  const refuse = (e: KeyboardEvent, el: Element | null) => {
    if (refusesMenuKey(e, el, shortcuts())) e.preventDefault();
  };
  // Monaco and ProseMirror skip a prevented key, so theirs is refused after they have seen it.
  const ownsKeys = (el: Element | null) =>
    isEditorEntry(el) || (el instanceof HTMLElement && el.isContentEditable);
  const elementOf = (e: KeyboardEvent) => (e.target instanceof Element ? e.target : null);
  // Capture, because a field may stop the key before it bubbles here.
  const onCapture = (e: KeyboardEvent) => {
    const el = elementOf(e);
    if (!ownsKeys(el)) refuse(e, el);
  };
  const onBubble = (e: KeyboardEvent) => {
    const el = elementOf(e);
    if (ownsKeys(el)) refuse(e, el);
  };
  target.addEventListener('keydown', onCapture, true);
  target.addEventListener('keydown', onBubble);
  return () => {
    target.removeEventListener('keydown', onCapture, true);
    target.removeEventListener('keydown', onBubble);
  };
}

/** The part of a Monaco editor undo needs. */
export interface HistoryEditor {
  hasTextFocus(): boolean;
  trigger(source: string, handlerId: string, payload: unknown): void;
}

/** Undo or redo in whatever has focus, else in the file explorer. */
export function runHistoryCommand(
  command: HistoryCommand,
  o: { focused: Element | null; editors: readonly HistoryEditor[]; explorer: () => void },
): void {
  const target = historyTarget(o.focused);
  if (target === 'none') return;
  const editor = o.editors.find((e) => e.hasTextFocus());
  if (editor) editor.trigger('menu', command, null);
  else if (isGuest(o.focused)) o.focused[command]();
  // execCommand is the only way to reach a field's own undo stack.
  else if (target === 'field') document.execCommand(command);
  else o.explorer();
}

/**
 * Close Tab. On a Mac it closes only what is in front: an overlay, else the Board or Canvas, else
 * the tab, else the window through its usual guard. Elsewhere it closes the tab or does nothing.
 */
export function closeTabOrWindow(o: {
  activeId: string | null;
  mac: boolean;
  /** True when an overlay was open, whether or not it agreed to close. */
  dismissOverlay: () => boolean;
  /** A dialog outside the overlay stack, such as the Board's card editor, is open. */
  dialogOpen: boolean;
  covered: boolean;
  uncover: () => void;
  closeTab: (id: string) => void;
  closeWindow: () => void;
}): void {
  if (o.mac) {
    if (o.dismissOverlay() || o.dialogOpen) return;
    if (o.covered) {
      o.uncover();
      return;
    }
  }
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
