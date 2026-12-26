import type { KeyboardEvent, MenuItem, MenuItemConstructorOptions } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SHORTCUT_ACTIONS } from '../../../../packages/client/shortcuts';
import {
  type MacShellActions,
  MENU_COMMAND_IDS,
  type MenuState,
} from '../../../../packages/workspace/contracts/mac-shell';
import { createAppMenu, isHeldCombo, toAccelerator } from './app-menu';

type Item = MenuItemConstructorOptions;
const submenu = (i: Item): Item[] => (Array.isArray(i.submenu) ? i.submenu : []);

function setup() {
  const installed: (Item[] | null)[] = [];
  const actions = {
    newWindow: vi.fn(),
    openConduit: vi.fn(),
    runCommand: vi.fn(),
    checkForUpdates: vi.fn(),
    openExternal: vi.fn(),
    stopAllAgents: vi.fn(),
    quit: vi.fn(),
  } satisfies MacShellActions;
  const surface = createAppMenu<Item[]>({
    Menu: {
      buildFromTemplate: (t) => t,
      setApplicationMenu: (m) => void installed.push(m),
    },
    actions,
    appName: 'Conduit',
  });
  const menus = () => installed.at(-1) ?? [];
  const menu = (label: string) => submenu(menus().find((m) => m.label === label) ?? {});
  const item = (label: string): Item => {
    const found = menus()
      .flatMap(submenu)
      .find((i) => i.label === label);
    if (!found) throw new Error(`no menu item "${label}"`);
    return found;
  };
  const choose = (label: string, byKey: boolean) => {
    const event: KeyboardEvent = { triggeredByAccelerator: byKey };
    item(label).click?.({} as MenuItem, undefined, event);
  };
  return { surface, actions, installed, menus, menu, item, choose };
}

const state = (over: Partial<MenuState> = {}): MenuState => ({
  combos: Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.id, a.defaultCombo])),
  disabled: [],
  ...over,
});

describe('toAccelerator', () => {
  it.each([
    ['Mod+N', 'Command+N'],
    ['Mod+Shift+`', 'Command+Shift+`'],
    ['Mod+Alt+ArrowRight', 'Command+Alt+Right'],
    ['Mod+Ctrl+PageDown', 'Command+Control+PageDown'],
    ['Mod+Enter', 'Command+Return'],
    ['Mod+ ', 'Command+Space'],
    ['Mod+Shift+F12', 'Command+Shift+F12'],
    ['Mod+,', 'Command+,'],
  ])('%s becomes %s', (combo, accelerator) => {
    expect(toAccelerator(combo)).toBe(accelerator);
  });

  it.each([[''], ['Ctrl+1…9'], ['Mod+é'], ['Mod+MediaPlayPause'], ['Mod++']])(
    'offers none for %j',
    (combo) => {
      expect(toAccelerator(combo)).toBeUndefined();
    },
  );
});

describe('toAccelerator leaves the shell and editor their keys', () => {
  it.each([['Ctrl+K'], ['Ctrl+Tab'], ['Alt+N'], ['Shift+F12'], ['F5'], ['K']])(
    'registers nothing for %s',
    (combo) => {
      expect(toAccelerator(combo)).toBeUndefined();
    },
  );

  it('does not mistake an inherited property for a key or modifier', () => {
    expect(toAccelerator('Mod+constructor')).toBeUndefined();
    expect(toAccelerator('Mod+toString+K')).toBeUndefined();
  });
});

describe('isHeldCombo', () => {
  const input = {
    type: 'keyDown',
    key: 'w',
    code: 'KeyW',
    meta: true,
    control: false,
    alt: false,
    shift: false,
    isAutoRepeat: true,
  };

  it('is true only for an auto-repeat of that very chord', () => {
    expect(isHeldCombo(input, 'Mod+W')).toBe(true);
    expect(isHeldCombo({ ...input, isAutoRepeat: false }, 'Mod+W')).toBe(false);
    expect(isHeldCombo({ ...input, type: 'keyUp' }, 'Mod+W')).toBe(false);
    expect(isHeldCombo({ ...input, shift: true, key: 'W' }, 'Mod+W')).toBe(false);
    expect(isHeldCombo({ ...input, meta: false, control: true }, 'Mod+W')).toBe(false);
    expect(isHeldCombo(input, 'Mod+K')).toBe(false);
    expect(isHeldCombo(input, '')).toBe(false);
  });

  it('follows a rebind', () => {
    const held = { ...input, key: '~', code: 'Backquote', shift: true };
    expect(isHeldCombo(held, 'Mod+Shift+`')).toBe(true);
  });
});

describe('createAppMenu', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
    t.surface.setState(state());
  });

  it('builds the spec menus in order', () => {
    const shape = t
      .menus()
      .map((m) => [m.label, submenu(m).map((i) => (i.type === 'separator' ? '-' : i.label))]);
    expect(shape).toEqual([
      [
        'Conduit',
        [
          'About Conduit',
          'Check for Updates…',
          '-',
          'Settings…',
          '-',
          'Services',
          '-',
          'Hide Conduit',
          'Hide Others',
          'Show All',
          '-',
          'Quit Conduit',
        ],
      ],
      [
        'File',
        [
          'New Session…',
          'New Window',
          'Open Shell',
          '-',
          'Reopen Closed Tab',
          'Save',
          '-',
          'Close Tab',
          'Close Window',
        ],
      ],
      ['Edit', ['Undo', 'Redo', '-', 'Cut', 'Copy', 'Paste', 'Select All', '-', 'Find in Files']],
      [
        'View',
        [
          'Command Palette',
          'Search',
          'Sidebar',
          'Explorer',
          'Git History',
          'Review Changes',
          '-',
          'Enter Full Screen',
        ],
      ],
      [
        'Session',
        [
          'Next Session',
          'Previous Session',
          'Last Session',
          '-',
          'Open Request That Needs You',
          'Focus Terminal',
        ],
      ],
      ['Window', ['Minimize', 'Zoom', '-', 'Bring All to Front']],
      ['Help', ["What's New", 'Conduit on GitHub', 'Report an Issue']],
    ]);
  });

  it('uses the system roles, which carry the open-windows list and Services', () => {
    const roles = (label: string) => t.menu(label).flatMap((i) => (i.role ? [i.role] : []));
    expect(roles('Conduit')).toEqual(['services', 'hide', 'hideOthers', 'unhide', 'quit']);
    expect(roles('File')).toEqual(['close']);
    expect(roles('Edit')).toEqual(['cut', 'copy', 'paste', 'selectAll']);
    expect(roles('View')).toEqual(['togglefullscreen']);
    expect(roles('Window')).toEqual(['minimize', 'zoom', 'front']);
    expect(t.menus().flatMap((m) => (m.role ? [m.role] : []))).toEqual(['window', 'help']);
    expect(t.item('Close Window').accelerator).toBe('Shift+Command+W');
    expect(t.item('Enter Full Screen').accelerator).toBe('Control+Command+F');
  });

  it('offers every contract command exactly once', () => {
    for (const i of t.menus().flatMap(submenu)) i.click?.({} as MenuItem, undefined, {});
    const ran = t.actions.runCommand.mock.calls.map(([c]) => c.command);
    expect([...ran].sort()).toEqual([...MENU_COMMAND_IDS, 'openAbout', 'openReleaseNotes'].sort());
  });

  it('shows the current binding and follows a rebind', () => {
    expect(t.item('New Session…').accelerator).toBe('Command+N');
    expect(t.item('New Window').accelerator).toBe('Command+Shift+N');
    expect(t.item('Next Session').accelerator).toBeUndefined();
    t.surface.setState(state({ combos: { newSession: 'Mod+Alt+J' } }));
    expect(t.item('New Session…').accelerator).toBe('Command+Alt+J');
    expect(t.item('New Window').accelerator).toBeUndefined();
  });

  it('registers no Control or Option chord, New Window and Focus Terminal included', () => {
    expect(t.item('Focus Terminal').accelerator).toBeUndefined();
    t.surface.setState(state({ combos: { openReview: 'Ctrl+K', newWindow: 'Alt+N' } }));
    expect(t.item('Review Changes').accelerator).toBeUndefined();
    expect(t.item('New Window').accelerator).toBeUndefined();
  });

  it('names the full screen item for what it does now, and rebuilds only when that changes', () => {
    const before = t.installed.length;
    t.surface.setFullScreen(false);
    expect(t.installed).toHaveLength(before);
    t.surface.setFullScreen(true);
    expect(t.item('Exit Full Screen')).toMatchObject({
      role: 'togglefullscreen',
      accelerator: 'Control+Command+F',
    });
    expect(t.menu('View').map((i) => i.label)).not.toContain('Enter Full Screen');
    t.surface.setFullScreen(true);
    t.surface.setState(state());
    expect(t.installed).toHaveLength(before + 1);
    t.surface.setState(state({ disabled: ['save'] }));
    expect(t.item('Exit Full Screen').role).toBe('togglefullscreen');
    t.surface.setFullScreen(false);
    expect(t.item('Enter Full Screen').role).toBe('togglefullscreen');
    t.surface.dispose();
    const after = t.installed.length;
    t.surface.setFullScreen(true);
    expect(t.installed).toHaveLength(after);
  });

  it('disables what cannot run now', () => {
    t.surface.setState(state({ disabled: ['save', 'undo'] }));
    expect(t.item('Save').enabled).toBe(false);
    expect(t.item('Undo').enabled).toBe(false);
    expect(t.item('Redo').enabled).toBe(true);
  });

  it('says whether a key or a click chose the item', () => {
    t.choose('Review Changes', true);
    t.choose('Review Changes', false);
    expect(t.actions.runCommand.mock.calls).toEqual([
      [{ command: 'openReview', byKey: true }],
      [{ command: 'openReview', byKey: false }],
    ]);
  });

  it('runs the window, update and link items in main', () => {
    t.choose('New Window', true);
    t.choose('Check for Updates…', false);
    t.choose('Conduit on GitHub', false);
    t.choose('Report an Issue', false);
    expect(t.actions.newWindow).toHaveBeenCalledOnce();
    expect(t.actions.checkForUpdates).toHaveBeenCalledOnce();
    expect(t.actions.openExternal.mock.calls).toEqual([
      ['https://github.com/nima-karami/conduit'],
      ['https://github.com/nima-karami/conduit/issues/new'],
    ]);
    expect(t.actions.runCommand).not.toHaveBeenCalled();
  });

  it('with no window keeps the bindings and only what can open one', () => {
    t.surface.setState(null);
    const enabled = t
      .menus()
      .flatMap(submenu)
      .filter((i) => i.click && i.enabled !== false)
      .map((i) => i.label);
    expect(enabled).toEqual([
      'About Conduit',
      'Check for Updates…',
      'Settings…',
      'New Session…',
      'New Window',
      "What's New",
      'Conduit on GitHub',
      'Report an Issue',
    ]);
    expect(t.item('New Session…').accelerator).toBe('Command+N');
  });

  it('installs a menu at once, rebuilds only on a change, and removes it on dispose', () => {
    expect(setup().installed).toHaveLength(1);
    const before = t.installed.length;
    t.surface.setState(state());
    expect(t.installed).toHaveLength(before);
    t.surface.dispose();
    expect(t.installed.at(-1)).toBeNull();
    const after = t.installed.length;
    t.surface.setState(state({ disabled: ['save'] }));
    expect(t.installed).toHaveLength(after);
  });
});
