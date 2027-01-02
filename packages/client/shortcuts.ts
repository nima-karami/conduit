import type { AppSettings } from '@conduit/workspace/settings';
import type { OverlayEntry } from './workbench/overlay-stack';

// Keybinding registry + matching. Combos use a `Mod` token that means Ctrl on
// Windows/Linux and ⌘ on macOS, plus a literal `Ctrl` token that means the control key
// on EVERY platform (the built-in nav set is Ctrl-based because ⌘+Tab/⌘+` are OS-reserved
// on macOS). Bindings are data-driven so they can be rebound in Settings and matched by
// the window handlers in App.

export interface ShortcutAction {
  id: string;
  description: string;
  group: string;
  /** '' ⇒ unbound: never matches, shown as "Unassigned". */
  defaultCombo: string;
  /** Absent ⇒ 'app'. 'editor' rows are dispatched by Monaco only, never by app.tsx. */
  scope?: 'app' | 'editor';
  /** Monaco built-in id; also the key into NAVIGATION / runNavCommand. */
  monacoCommand?: string;
}

export const WORKSPACE_NAVIGATION_ACTIONS = [
  { id: 'nextSession', description: 'Next session', group: 'Sessions', defaultCombo: '' },
  { id: 'previousSession', description: 'Previous session', group: 'Sessions', defaultCombo: '' },
  { id: 'lastSession', description: 'Switch to last session', group: 'Sessions', defaultCombo: '' },
  { id: 'focusSessions', description: 'Focus sessions', group: 'Navigation', defaultCombo: '' },
  { id: 'focusEditor', description: 'Focus editor', group: 'Navigation', defaultCombo: '' },
] as const satisfies readonly ShortcutAction[];

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  ...WORKSPACE_NAVIGATION_ACTIONS,
  {
    id: 'openSearch',
    description: 'Search files & sessions',
    group: 'Navigation',
    defaultCombo: 'Mod+P',
  },
  { id: 'navBack', description: 'Go back', group: 'Navigation', defaultCombo: 'Alt+ArrowLeft' },
  {
    id: 'navForward',
    description: 'Go forward',
    group: 'Navigation',
    defaultCombo: 'Alt+ArrowRight',
  },
  {
    id: 'openCommands',
    description: 'Command palette',
    group: 'Navigation',
    defaultCombo: 'Mod+Shift+P',
  },
  {
    id: 'openSoonestRequest',
    description: 'Open the request that needs you soonest',
    group: 'Navigation',
    defaultCombo: 'Mod+Shift+Y',
  },
  {
    id: 'switchView',
    description: 'Switch between Dashboard and Editor',
    group: 'Navigation',
    defaultCombo: '',
  },
  {
    id: 'openReview',
    description: 'Review all changes',
    group: 'Navigation',
    defaultCombo: 'Mod+Shift+R',
  },
  {
    id: 'openGlobalSearch',
    description: 'Find in files',
    group: 'Navigation',
    defaultCombo: 'Mod+Shift+F',
  },
  {
    id: 'openGitHistory',
    description: 'Open git history',
    group: 'Navigation',
    defaultCombo: 'Mod+Shift+G',
  },
  { id: 'toggleSidebar', description: 'Toggle sidebar', group: 'Layout', defaultCombo: 'Mod+B' },
  {
    id: 'toggleExplorer',
    description: 'Toggle explorer',
    group: 'Layout',
    defaultCombo: 'Mod+Shift+E',
  },
  { id: 'newSession', description: 'New session', group: 'Sessions', defaultCombo: 'Mod+N' },
  { id: 'newWindow', description: 'New window', group: 'Sessions', defaultCombo: 'Mod+Shift+N' },
  // The empty state's other two routes (§7.2). The design prints Ctrl+Shift+T and
  // Ctrl+Shift+R beside them, but both are already bound below (reopen closed tab / review
  // all changes), so these take free combos instead of shadowing a working binding — the
  // empty state renders whatever is bound here, never a fixed keystroke.
  {
    id: 'openShell',
    description: 'Open a shell',
    group: 'Sessions',
    defaultCombo: 'Mod+Shift+`',
  },
  {
    id: 'reopenLastSession',
    description: 'Reopen last session',
    group: 'Sessions',
    defaultCombo: 'Mod+Shift+O',
  },
  { id: 'closeTab', description: 'Close editor tab', group: 'Editor', defaultCombo: 'Mod+W' },
  {
    id: 'reopenClosedTab',
    description: 'Reopen closed tab',
    group: 'Editor',
    defaultCombo: 'Mod+Shift+T',
  },
  // Editor-scoped (Monaco owns the keystroke), but rebindable here like everything else —
  // code-viewer translates the effective combo through packages/client/monaco/monaco-keybinding.ts.
  { id: 'nextChange', description: 'Next change', group: 'Editor', defaultCombo: 'Alt+F5' },
  {
    id: 'prevChange',
    description: 'Previous change',
    group: 'Editor',
    defaultCombo: 'Shift+Alt+F5',
  },
  // NOT VS Code's Mod+Shift+V for this: Ctrl+Shift+V is already terminal paste
  // (packages/client/terminal/terminal-clipboard.ts:5). Mod+Shift+H was checked free against every
  // defaultCombo in this file.
  {
    id: 'toggleHtmlView',
    description: 'Toggle HTML rendered/source view',
    group: 'Editor',
    defaultCombo: 'Mod+Shift+H',
  },
  {
    id: 'splitEditorRight',
    description: 'Split editor right',
    group: 'Editor groups',
    defaultCombo: 'Mod+\\',
  },
  {
    id: 'moveTabNextGroup',
    description: 'Move tab to next editor group',
    group: 'Editor groups',
    defaultCombo: 'Mod+Alt+ArrowRight',
  },
  {
    id: 'moveTabPrevGroup',
    description: 'Move tab to previous editor group',
    group: 'Editor groups',
    defaultCombo: 'Mod+Alt+ArrowLeft',
  },
  // Unbound by default: see split-editor spec D3.
  {
    id: 'focusLeftGroup',
    description: 'Focus left editor group',
    group: 'Editor groups',
    defaultCombo: '',
  },
  {
    id: 'focusRightGroup',
    description: 'Focus right editor group',
    group: 'Editor groups',
    defaultCombo: '',
  },
  {
    id: 'toggleWordWrap',
    description: 'Toggle word wrap',
    group: 'Editor',
    defaultCombo: 'Alt+Z',
    scope: 'editor',
  },
  {
    id: 'editorZoomIn',
    description: 'Zoom text in',
    group: 'Editor',
    defaultCombo: 'Mod+=',
    scope: 'editor',
  },
  {
    id: 'editorZoomOut',
    description: 'Zoom text out',
    group: 'Editor',
    defaultCombo: 'Mod+-',
    scope: 'editor',
  },
  {
    id: 'editorZoomReset',
    description: 'Reset text zoom',
    group: 'Editor',
    defaultCombo: 'Mod+0',
    scope: 'editor',
  },
  // No actionMap entry in app.tsx on purpose: Monaco owns these chords (nav-keybindings spec §2.2).
  {
    id: 'goToDefinition',
    description: 'Go to Definition',
    group: 'Code navigation',
    defaultCombo: 'F12',
    scope: 'editor',
    monacoCommand: 'editor.action.revealDefinition',
  },
  {
    id: 'goToImplementation',
    description: 'Go to Implementations',
    group: 'Code navigation',
    defaultCombo: 'Mod+F12',
    scope: 'editor',
    monacoCommand: 'editor.action.goToImplementation',
  },
  {
    id: 'goToReferences',
    description: 'Go to References',
    group: 'Code navigation',
    defaultCombo: 'Shift+F12',
    scope: 'editor',
    monacoCommand: 'editor.action.goToReferences',
  },
  { id: 'openSettings', description: 'Open settings', group: 'General', defaultCombo: 'Mod+,' },
  // Global Save (K2) reachable outside the editor (terminal, sidebar, filter). Both this
  // and Monaco's own Ctrl+S route to the active doc's save, which self-guards (clean/
  // in-flight → no-op), so a double-fire is harmless.
  { id: 'save', description: 'Save file', group: 'General', defaultCombo: 'Mod+S' },
  // File-explorer undo/redo, intentionally NOT allowed-while-typing: when an editor/input
  // is focused Ctrl+Z must reach that widget (Monaco's own undo). isTypingEntry + the
  // .monaco-editor ancestor check in app.tsx skip the global handler while typing.
  { id: 'undo', description: 'Undo file operation', group: 'Explorer', defaultCombo: 'Mod+Z' },
  {
    id: 'redo',
    description: 'Redo file operation',
    group: 'Explorer',
    defaultCombo: 'Mod+Shift+Z',
  },
  // Built-in navigation: literal Ctrl on every platform (⌘+Tab/⌘+` are OS-reserved on
  // macOS). Rebindable like the rest; navGoToTab's 1…9 range is intrinsic, only its prefix.
  {
    id: 'navNextTab',
    description: 'Next tab',
    group: 'Built-in navigation',
    defaultCombo: 'Ctrl+Tab',
  },
  {
    id: 'navPrevTab',
    description: 'Previous tab',
    group: 'Built-in navigation',
    defaultCombo: 'Ctrl+Shift+Tab',
  },
  {
    id: 'navPrevTabPage',
    description: 'Previous tab (Page Up)',
    group: 'Built-in navigation',
    defaultCombo: 'Ctrl+PageUp',
  },
  {
    id: 'navNextTabPage',
    description: 'Next tab (Page Down)',
    group: 'Built-in navigation',
    defaultCombo: 'Ctrl+PageDown',
  },
  {
    id: 'navFocusTerminal',
    description: 'Toggle terminal focus',
    group: 'Built-in navigation',
    defaultCombo: 'Ctrl+`',
  },
  {
    id: 'navGoToTab',
    description: 'Go to tab 1–9',
    group: 'Built-in navigation',
    defaultCombo: 'Ctrl+1…9',
  },
];

/** Keys of the Mac menu's own system items (apps/desktop/main/shell/app-menu.ts). */
export const MAC_SYSTEM_COMBOS: ReadonlySet<string> = new Set([
  'Mod+Q',
  'Mod+H',
  'Mod+Alt+H',
  'Mod+M',
  'Mod+Shift+W',
  'Mod+Ctrl+F',
]);

/** Minimal structural shape of a keydown — avoids a DOM-lib dependency so this
 *  module type-checks in both the node and webview tsconfigs. DOM KeyboardEvent
 *  is structurally compatible. */
export interface KeyEvt {
  key: string;
  // Physical key code; used to normalize the backquote independent of layout/shift.
  code?: string;
  // Legacy virtual-key code: what Monaco resolves chords on, so editor rows record from it.
  keyCode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

// The navGoToTab family: a rebindable modifier prefix + the intrinsic 1–9 range.
const DIGIT_FAMILY = '1…9';

function keyToken(e: KeyEvt): string {
  if (e.code === 'Backquote') return '`';
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

export const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
// Windows delivers thumb buttons as the per-window `app-command` (browser-backward/forward),
// not as DOM button 3/4. The renderer gates its DOM thumb-button path off here so a single
// physical press navigates exactly once (host app-command is authoritative on Windows; §3.3).
export const isWindows = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform);

/** Capture a normalized combo string from a keydown, or null if only modifiers. */
export function comboFromEvent(e: KeyEvt): string | null {
  const k = e.key;
  if (k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta') return null;
  const parts: string[] = [];
  if (isMac ? e.metaKey : e.ctrlKey) parts.push('Mod');
  // Literal Ctrl is distinct from Mod only on macOS (where Mod is ⌘). Elsewhere the ctrl
  // key IS the primary modifier, already recorded as Mod above.
  if (isMac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  // A modified digit 1–9 records as the navGoToTab family prefix; a bare digit is literal.
  if (parts.length > 0 && /^[1-9]$/.test(k)) parts.push(DIGIT_FAMILY);
  else parts.push(keyToken(e));
  return parts.join('+');
}

/** Does a keydown match a combo string? */
export function matchCombo(e: KeyEvt, combo: string): boolean {
  if (combo === '') return false;
  const parts = combo.split('+');
  const key = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1));
  // On macOS Mod (⌘) and Ctrl (control) are independent keys; elsewhere both tokens mean
  // the ctrl key, so a stored Ctrl+… nav combo still matches on every platform.
  const expectMeta = isMac ? mods.has('Mod') : false;
  const expectCtrl = isMac ? mods.has('Ctrl') : mods.has('Mod') || mods.has('Ctrl');
  if (!!e.metaKey !== expectMeta) return false;
  if (!!e.ctrlKey !== expectCtrl) return false;
  if (mods.has('Alt') !== !!e.altKey) return false;
  if (mods.has('Shift') !== !!e.shiftKey) return false;
  if (key === DIGIT_FAMILY) return /^[1-9]$/.test(e.key);
  return keyToken(e) === key;
}

const MAC_MODIFIERS = [
  ['Ctrl', '⌃'],
  ['Alt', '⌥'],
  ['Shift', '⇧'],
  ['Mod', '⌘'],
] as const;
const MAC_KEYS: Readonly<Record<string, string>> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Enter: '↩',
  Backspace: '⌫',
  Delete: '⌦',
};

export function shortcutKeycaps(combo: string, mac = isMac) {
  const parts = combo.split('+');
  const key = parts[parts.length - 1];
  const modifiers = new Set(parts.slice(0, -1));
  const caps = mac
    ? MAC_MODIFIERS.filter(([token]) => modifiers.has(token)).map(([id, label]) => ({ id, label }))
    : [...modifiers].map((id) => ({ id, label: id === 'Mod' ? 'Ctrl' : id }));
  return [...caps, { id: `key:${key}`, label: MAC_KEYS[key] ?? key }];
}

/** The form macOS menus print: ⌃⌥⇧⌘ in that order, then the key, unseparated. */
const macCombo = (combo: string) =>
  shortcutKeycaps(combo, true)
    .map(({ label }) => label)
    .join('');

const joinCombo = (combo: string, separator: string): string =>
  combo
    .split('+')
    .map((p) => (p === 'Mod' ? 'Ctrl' : p))
    .join(separator);

/** Human-readable combo for display. */
export function formatCombo(combo: string): string {
  if (combo === '') return 'Unassigned';
  return isMac ? macCombo(combo) : joinCombo(combo, ' + ');
}

/** Same combo as it reads inside a sentence or a tooltip: `Ctrl+S`, or `⌘S` on a Mac. */
export function formatComboInline(combo: string): string {
  return isMac ? macCombo(combo) : joinCombo(combo, '+');
}

/** Same combo as a narrow chip: modifier glyphs, no separators. For inline key caps
 *  sitting beside content that needs the width (the empty state's route rows). */
export function formatComboCompact(combo: string): string {
  if (isMac) return macCombo(combo);
  const glyph: Record<string, string> = { Mod: 'Ctrl', Shift: '⇧' };
  return combo
    .split('+')
    .map((p) => glyph[p] ?? p)
    .join(' ');
}

/** Effective combo for an action: user override (if any) else default. */
export function effectiveCombo(action: ShortcutAction, overrides: Record<string, string>): string {
  return overrides[action.id] || action.defaultCombo;
}

function boundCombo(actionId: string, shortcuts: AppSettings['shortcuts']): string {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === actionId);
  return action ? effectiveCombo(action, shortcuts) : '';
}

/** Act on the tabs and panels of Editor, so they do nothing while Dashboard covers them. */
export const EDITOR_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  'toggleSidebar',
  'toggleExplorer',
  'nextChange',
  'prevChange',
  'toggleHtmlView',
  'splitEditorRight',
  'moveTabNextGroup',
  'moveTabPrevGroup',
  'focusLeftGroup',
  'focusRightGroup',
  'save',
  'undo',
  'redo',
  'navNextTab',
  'navPrevTab',
  'navPrevTabPage',
  'navNextTabPage',
  'navGoToTab',
]);

/** These look at what is in front of the person themselves. */
const SEES_DIALOGS: ReadonlySet<string> = new Set(['undo', 'redo']);

/**
 * What a dialog is about must not change or go away behind it. Settings and search have always let
 * the other shortcuts through (`opensMore`), but not those of a dialog on top of them; a menu holds
 * only the way to the other view.
 */
export function waitsForDialog(
  actionId: string,
  over: { stack: readonly OverlayEntry[]; mac: boolean },
): boolean {
  if (over.stack.length === 0) return false;
  if (actionId === 'switchView') return true;
  // On a Mac, Close Tab closes the dialog.
  if (SEES_DIALOGS.has(actionId) || (over.mac && actionId === 'closeTab')) return false;
  const dialog = over.stack.findLast(({ kind }) => kind === 'modal');
  return dialog !== undefined && !dialog.opensMore;
}

/** Display form of an action's bound combo; undefined for an unknown or unbound action. */
export function comboLabel(
  actionId: string,
  shortcuts: AppSettings['shortcuts'],
): string | undefined {
  const combo = boundCombo(actionId, shortcuts);
  return combo === '' ? undefined : formatCombo(combo);
}

/** `comboLabel` in the inline form, for a sentence or a tooltip. */
export function comboHint(
  actionId: string,
  shortcuts: AppSettings['shortcuts'],
): string | undefined {
  const combo = boundCombo(actionId, shortcuts);
  return combo === '' ? undefined : formatComboInline(combo);
}

/** `aria-keyshortcuts` form of an action's bound combo (WAI-ARIA modifier names); undefined
 *  when unbound or when the binding is a key family no single ARIA value can name. */
export function ariaKeyShortcut(
  actionId: string,
  shortcuts: AppSettings['shortcuts'],
): string | undefined {
  const combo = boundCombo(actionId, shortcuts);
  if (combo === '' || combo.endsWith(DIGIT_FAMILY)) return undefined;
  const names: Record<string, string> = { Mod: isMac ? 'Meta' : 'Control', Ctrl: 'Control' };
  return combo
    .split('+')
    .map((p) => names[p] ?? p)
    .join('+');
}
