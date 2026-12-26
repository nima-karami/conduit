import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { KeyEvt } from './shortcuts';

type Shortcuts = typeof import('./shortcuts');
let ariaKeyShortcut: Shortcuts['ariaKeyShortcut'];
let comboFromEvent: Shortcuts['comboFromEvent'];
let comboLabel: Shortcuts['comboLabel'];
let effectiveCombo: Shortcuts['effectiveCombo'];
let findConflicts: typeof import('./navigation/nav-keybindings')['findConflicts'];
let formatCombo: Shortcuts['formatCombo'];
let matchCombo: Shortcuts['matchCombo'];
let SHORTCUT_ACTIONS: Shortcuts['SHORTCUT_ACTIONS'];
let waitsForDialog: Shortcuts['waitsForDialog'];

beforeAll(async () => {
  vi.resetModules();
  vi.stubGlobal('navigator', { platform: 'Win32' });
  ({
    ariaKeyShortcut,
    comboFromEvent,
    comboLabel,
    effectiveCombo,
    formatCombo,
    matchCombo,
    SHORTCUT_ACTIONS,
    waitsForDialog,
  } = await import('./shortcuts'));
  ({ findConflicts } = await import('./navigation/nav-keybindings'));
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const ev = (o: KeyEvt): KeyEvt => o;

describe('shortcuts', () => {
  it('captures combos from events', () => {
    expect(comboFromEvent(ev({ key: 'p', ctrlKey: true }))).toBe('Mod+P');
    expect(comboFromEvent(ev({ key: 'P', ctrlKey: true, shiftKey: true }))).toBe('Mod+Shift+P');
    expect(comboFromEvent(ev({ key: ',', ctrlKey: true }))).toBe('Mod+,');
    expect(comboFromEvent(ev({ key: 'k' }))).toBe('K'); // no mod
  });

  it('returns null for modifier-only keydowns', () => {
    expect(comboFromEvent(ev({ key: 'Control', ctrlKey: true }))).toBeNull();
    expect(comboFromEvent(ev({ key: 'Shift', shiftKey: true }))).toBeNull();
  });

  it('matches events against combos', () => {
    expect(matchCombo(ev({ key: 'p', ctrlKey: true }), 'Mod+P')).toBe(true);
    expect(matchCombo(ev({ key: 'p', ctrlKey: true, shiftKey: true }), 'Mod+P')).toBe(false);
    expect(matchCombo(ev({ key: 'P', ctrlKey: true, shiftKey: true }), 'Mod+Shift+P')).toBe(true);
    expect(matchCombo(ev({ key: ',', ctrlKey: true }), 'Mod+,')).toBe(true);
    expect(matchCombo(ev({ key: 'p' }), 'Mod+P')).toBe(false); // missing mod
  });

  it('resolves effective combos with overrides', () => {
    const a = SHORTCUT_ACTIONS[0];
    expect(effectiveCombo(a, {})).toBe(a.defaultCombo);
    expect(effectiveCombo(a, { [a.id]: 'Mod+K' })).toBe('Mod+K');
  });

  it('exposes a global Save action bound to Mod+S (K2)', () => {
    const save = SHORTCUT_ACTIONS.find((s) => s.id === 'save');
    expect(save).toBeDefined();
    expect(save?.defaultCombo).toBe('Mod+S');
    // It must actually MATCH a Ctrl+S keydown so a press anywhere routes to it.
    expect(matchCombo(ev({ key: 's', ctrlKey: true }), save?.defaultCombo ?? '')).toBe(true);
  });

  it('binds git history (Mod+Shift+G) and reopen-closed-tab (Mod+Shift+T)', () => {
    const hist = SHORTCUT_ACTIONS.find((s) => s.id === 'openGitHistory');
    expect(hist?.defaultCombo).toBe('Mod+Shift+G');
    expect(
      matchCombo(ev({ key: 'G', ctrlKey: true, shiftKey: true }), hist?.defaultCombo ?? ''),
    ).toBe(true);
    const reopen = SHORTCUT_ACTIONS.find((s) => s.id === 'reopenClosedTab');
    expect(reopen?.defaultCombo).toBe('Mod+Shift+T');
  });

  it('registers the built-in nav actions as ordinary rebindable Ctrl combos', () => {
    const byId = (id: string) => SHORTCUT_ACTIONS.find((s) => s.id === id);
    expect(byId('navNextTab')?.defaultCombo).toBe('Ctrl+Tab');
    expect(byId('navPrevTab')?.defaultCombo).toBe('Ctrl+Shift+Tab');
    expect(byId('navPrevTabPage')?.defaultCombo).toBe('Ctrl+PageUp');
    expect(byId('navNextTabPage')?.defaultCombo).toBe('Ctrl+PageDown');
    expect(byId('navFocusTerminal')?.defaultCombo).toBe('Ctrl+`');
    expect(byId('navGoToTab')?.defaultCombo).toBe('Ctrl+1…9');
    // `fixed` is gone — every action now flows through the matcher.
    expect(SHORTCUT_ACTIONS.some((s) => 'fixed' in s)).toBe(false);
  });

  it('matches the built-in nav combos via the literal Ctrl token', () => {
    expect(matchCombo(ev({ key: 'Tab', ctrlKey: true }), 'Ctrl+Tab')).toBe(true);
    expect(matchCombo(ev({ key: 'Tab', ctrlKey: true, shiftKey: true }), 'Ctrl+Shift+Tab')).toBe(
      true,
    );
    expect(matchCombo(ev({ key: 'Tab', ctrlKey: true }), 'Ctrl+Shift+Tab')).toBe(false);
    expect(matchCombo(ev({ key: 'PageUp', ctrlKey: true }), 'Ctrl+PageUp')).toBe(true);
    expect(matchCombo(ev({ key: 'PageDown', ctrlKey: true }), 'Ctrl+PageDown')).toBe(true);
    expect(matchCombo(ev({ key: '`', ctrlKey: true }), 'Ctrl+`')).toBe(true);
    // Backquote normalizes via e.code regardless of the layout-dependent e.key.
    expect(matchCombo(ev({ key: 'Dead', code: 'Backquote', ctrlKey: true }), 'Ctrl+`')).toBe(true);
    expect(matchCombo(ev({ key: 'Tab' }), 'Ctrl+Tab')).toBe(false);
  });

  it('matches the Ctrl+1…9 digit family (1 and 9 match, 0 does not)', () => {
    expect(matchCombo(ev({ key: '1', ctrlKey: true }), 'Ctrl+1…9')).toBe(true);
    expect(matchCombo(ev({ key: '9', ctrlKey: true }), 'Ctrl+1…9')).toBe(true);
    expect(matchCombo(ev({ key: '0', ctrlKey: true }), 'Ctrl+1…9')).toBe(false);
    expect(matchCombo(ev({ key: '1' }), 'Ctrl+1…9')).toBe(false);
    expect(matchCombo(ev({ key: '1', ctrlKey: true, shiftKey: true }), 'Ctrl+1…9')).toBe(false);
  });

  it('records nav keys and normalizes the digit family to a rebindable prefix', () => {
    expect(comboFromEvent(ev({ key: 'Tab', ctrlKey: true }))).toBe('Mod+Tab');
    expect(comboFromEvent(ev({ key: 'Dead', code: 'Backquote', ctrlKey: true }))).toBe('Mod+`');
    expect(comboFromEvent(ev({ key: '1', ctrlKey: true }))).toBe('Mod+1…9');
    expect(comboFromEvent(ev({ key: '9', ctrlKey: true }))).toBe('Mod+1…9');
    expect(comboFromEvent(ev({ key: '0', ctrlKey: true }))).toBe('Mod+0');
    // A bare digit (no modifier) records literally, not as the family.
    expect(comboFromEvent(ev({ key: '1' }))).toBe('1');
  });

  it('formats combos readably', () => {
    expect(formatCombo('Ctrl+Tab')).toBe('Ctrl + Tab');
    expect(formatCombo('Ctrl+Shift+Tab')).toBe('Ctrl + Shift + Tab');
    expect(formatCombo('Ctrl+PageUp')).toBe('Ctrl + PageUp');
    expect(formatCombo('Ctrl+PageDown')).toBe('Ctrl + PageDown');
    expect(formatCombo('Ctrl+`')).toBe('Ctrl + `');
    expect(formatCombo('Ctrl+1…9')).toBe('Ctrl + 1…9');
  });

  it('distinguishes Mod (⌘) from literal Ctrl on macOS', async () => {
    vi.resetModules();
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    const mac = await import('./shortcuts');
    // Mod is ⌘ (meta), never control.
    expect(mac.matchCombo({ key: 'p', metaKey: true }, 'Mod+P')).toBe(true);
    expect(mac.matchCombo({ key: 'p', ctrlKey: true }, 'Mod+P')).toBe(false);
    // Ctrl is control, never ⌘ — so Cmd+Tab (OS-reserved) does NOT trigger nav.
    expect(mac.matchCombo({ key: 'Tab', ctrlKey: true }, 'Ctrl+Tab')).toBe(true);
    expect(mac.matchCombo({ key: 'Tab', metaKey: true }, 'Ctrl+Tab')).toBe(false);
    // The recorder emits the two tokens distinctly.
    expect(mac.comboFromEvent({ key: 'p', metaKey: true })).toBe('Mod+P');
    expect(mac.comboFromEvent({ key: 'Tab', ctrlKey: true })).toBe('Ctrl+Tab');
    vi.unstubAllGlobals();
    vi.resetModules();
  });
});

describe('shortcut display', () => {
  const load = async (platform: string) => {
    vi.resetModules();
    vi.stubGlobal('navigator', { platform });
    return import('./shortcuts');
  };
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('shows Mac symbols on a Mac, in the system order', async () => {
    const mac = await load('MacIntel');
    expect(mac.formatCombo('Mod+Shift+P')).toBe('⇧⌘P');
    expect(mac.formatCombo('Ctrl+Tab')).toBe('⌃Tab');
    expect(mac.formatCombo('Mod+Alt+ArrowRight')).toBe('⌥⌘→');
    expect(mac.formatCombo('')).toBe('Unassigned');
    expect(mac.formatComboCompact('Mod+Shift+T')).toBe('⇧⌘T');
    expect(mac.formatComboInline('Mod+Enter')).toBe('⌘↩');
    expect(mac.comboHint('openSettings', {})).toBe('⌘,');
    expect(mac.comboHint('openSettings', { openSettings: 'Mod+Shift+K' })).toBe('⇧⌘K');
  });

  it('keeps the Windows forms', async () => {
    const win = await load('Win32');
    expect(win.formatCombo('Mod+Shift+P')).toBe('Ctrl + Shift + P');
    expect(win.formatComboCompact('Mod+Shift+T')).toBe('Ctrl ⇧ T');
    expect(win.formatComboInline('Mod+Enter')).toBe('Ctrl+Enter');
    expect(win.comboHint('openSettings', {})).toBe('Ctrl+,');
    expect(win.comboHint('nextSession', {})).toBeUndefined();
  });
});

describe('editor group shortcuts', () => {
  const combo = (id: string) => SHORTCUT_ACTIONS.find((s) => s.id === id)?.defaultCombo;

  it('Ctrl+\\ matches splitEditorRight on non-mac', () => {
    const c = combo('splitEditorRight');
    expect(c).toBe('Mod+\\');
    expect(matchCombo(ev({ key: '\\', ctrlKey: true }), c ?? '')).toBe(true);
  });

  it('an empty combo never matches', () => {
    expect(combo('focusLeftGroup')).toBe('');
    expect(combo('focusRightGroup')).toBe('');
    for (const e of [
      ev({ key: '' }),
      ev({ key: 'a' }),
      ev({ key: '\\', ctrlKey: true }),
      ev({ key: 'Unidentified' }),
    ]) {
      expect(matchCombo(e, '')).toBe(false);
    }
  });

  it('formatCombo of empty is Unassigned', () => {
    expect(formatCombo('')).toBe('Unassigned');
  });

  it('Mod+Alt+ArrowRight matches moveTabNextGroup', () => {
    const next = combo('moveTabNextGroup');
    const prev = combo('moveTabPrevGroup');
    expect(next).toBe('Mod+Alt+ArrowRight');
    expect(prev).toBe('Mod+Alt+ArrowLeft');
    expect(matchCombo(ev({ key: 'ArrowRight', ctrlKey: true, altKey: true }), next ?? '')).toBe(
      true,
    );
    expect(matchCombo(ev({ key: 'ArrowLeft', ctrlKey: true, altKey: true }), prev ?? '')).toBe(
      true,
    );
  });
});

describe('comboLabel', () => {
  it('is undefined for an unbound action, so no key hint renders', () => {
    expect(comboLabel('focusLeftGroup', {})).toBeUndefined();
    expect(comboLabel('focusLeftGroup', { focusLeftGroup: 'Mod+K' })).toBe('Ctrl + K');
    expect(comboLabel('save', {})).toBe('Ctrl + S');
  });

  it('names the bound combo for aria-keyshortcuts, omitting it when unbound', () => {
    expect(ariaKeyShortcut('openSearch', {})).toBe('Control+P');
    expect(ariaKeyShortcut('openSearch', { openSearch: 'Alt+Shift+O' })).toBe('Alt+Shift+O');
    expect(ariaKeyShortcut('focusLeftGroup', {})).toBeUndefined();
    expect(ariaKeyShortcut('no-such-action', {})).toBeUndefined();
  });
});

it('registers the workspace navigation commands without taking default keystrokes', () => {
  for (const id of [
    'nextSession',
    'previousSession',
    'lastSession',
    'focusSessions',
    'focusEditor',
  ]) {
    expect(SHORTCUT_ACTIONS.find((action) => action.id === id)?.defaultCombo).toBe('');
  }
});

it('ignores a stored binding for a command this version does not have', () => {
  const stored = { openBoard: 'Mod+K', openArchitecture: 'Mod+Shift+A' };
  expect(findConflicts('openReview', { ...stored, openReview: 'Mod+K' }, [])).toEqual([]);
  for (const action of SHORTCUT_ACTIONS)
    expect(effectiveCombo(action, stored), action.id).toBe(action.defaultCombo);
});

describe('waitsForDialog', () => {
  const dialog = { stack: [{ id: 1, kind: 'modal' }], mac: false } as const;
  const settings = { id: 1, kind: 'modal', opensMore: true } as const;

  it('nothing behind a dialog moves, whichever dialog it is', () => {
    for (const id of ['openReview', 'closeTab', 'toggleSidebar', 'switchView', 'newSession'])
      expect(waitsForDialog(id, dialog), id).toBe(true);
    expect(waitsForDialog('openReview', { ...dialog, stack: [] })).toBe(false);
  });

  it('Settings and search let shortcuts through, except to another view', () => {
    expect(waitsForDialog('openCommands', { ...dialog, stack: [settings] })).toBe(false);
    expect(waitsForDialog('switchView', { ...dialog, stack: [settings] })).toBe(true);
  });

  it('a dialog over Settings holds them again, also under its own menu', () => {
    const over = { id: 2, kind: 'modal' } as const;
    const menu = { id: 3, kind: 'popover' } as const;
    expect(waitsForDialog('closeTab', { ...dialog, stack: [settings, over] })).toBe(true);
    expect(waitsForDialog('closeTab', { ...dialog, stack: [settings, over, menu] })).toBe(true);
    expect(waitsForDialog('closeTab', { ...dialog, stack: [settings, menu] })).toBe(false);
  });

  it('a menu holds only the way to another view', () => {
    const menu = { ...dialog, stack: [{ id: 1, kind: 'popover' }] } as const;
    expect(waitsForDialog('toggleSidebar', menu)).toBe(false);
    expect(waitsForDialog('switchView', menu)).toBe(true);
  });

  it('leaves alone what looks at the dialog itself', () => {
    expect(waitsForDialog('undo', dialog)).toBe(false);
    expect(waitsForDialog('closeTab', { ...dialog, mac: true })).toBe(false);
  });
});
