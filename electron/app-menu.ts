// The macOS application menu. See docs/specs/2026-12-18-mac-app.md §2.
import type { MenuItemConstructorOptions } from 'electron';
import {
  type AppMenuSurface,
  type MacShellActions,
  MENU_COMMAND_IDS,
  type MenuCommand,
  type MenuCommandId,
  type MenuState,
} from '../src/contracts/mac-shell';

export interface AppMenuDeps<M> {
  /** Electron's `Menu`. */
  Menu: {
    buildFromTemplate(template: MenuItemConstructorOptions[]): M;
    setApplicationMenu(menu: M | null): void;
  };
  actions: MacShellActions;
  appName: string;
}

const REPO_URL = 'https://github.com/nima-karami/conduit';

/** Commands that open a window first when there is none. */
const WINDOWLESS: readonly MenuCommandId[] = ['newSession', 'openSettings'];
const NO_WINDOW_DISABLED = MENU_COMMAND_IDS.filter((id) => !WINDOWLESS.includes(id));

const MODIFIERS: Readonly<Record<string, string>> = {
  Mod: 'Command',
  Ctrl: 'Control',
  Alt: 'Alt',
  Shift: 'Shift',
};
const KEYS: Readonly<Record<string, string>> = {
  ' ': 'Space',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  Enter: 'Return',
};
const SAME_KEY =
  /^(?:[!-~]|F(?:[1-9]|1\d|2[0-4])|Tab|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown)$/;

/** A combo in the webview/shortcuts.ts grammar as an Electron accelerator; undefined when Electron
 *  has no name for it, because an unknown accelerator makes it reject the whole menu. */
export function toAccelerator(combo: string): string | undefined {
  const parts = combo.split('+');
  const key = parts[parts.length - 1];
  const name = KEYS[key] ?? (SAME_KEY.test(key) ? key : undefined);
  const tokens = parts.slice(0, -1);
  if (name === undefined || tokens.some((token) => !(token in MODIFIERS))) return undefined;
  return [...tokens.map((token) => MODIFIERS[token]), name].join('+');
}

type Item = MenuItemConstructorOptions;
const separator: Item = { type: 'separator' };

function template(state: MenuState, actions: MacShellActions, appName: string): Item[] {
  const run =
    (command: MenuCommand['command']): Item['click'] =>
    (_item, _window, event) =>
      actions.runCommand({ command, byKey: event.triggeredByAccelerator === true });
  const command = (id: MenuCommandId, label: string): Item => ({
    label,
    accelerator: toAccelerator(state.combos[id] ?? ''),
    enabled: !state.disabled.includes(id),
    click: run(id),
  });
  return [
    {
      label: appName,
      submenu: [
        { label: `About ${appName}`, click: run('openAbout') },
        { label: 'Check for Updates…', click: () => actions.checkForUpdates() },
        separator,
        command('openSettings', 'Settings…'),
        separator,
        { label: 'Services', role: 'services' },
        separator,
        { label: `Hide ${appName}`, role: 'hide' },
        { label: 'Hide Others', role: 'hideOthers' },
        { label: 'Show All', role: 'unhide' },
        separator,
        { label: `Quit ${appName}`, role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        command('newSession', 'New Session…'),
        {
          label: 'New Window',
          accelerator: toAccelerator(state.combos.newWindow ?? ''),
          click: () => actions.newWindow(),
        },
        command('openShell', 'Open Shell'),
        separator,
        command('reopenClosedTab', 'Reopen Closed Tab'),
        command('save', 'Save'),
        separator,
        command('closeTab', 'Close Tab'),
        { label: 'Close Window', role: 'close', accelerator: 'Shift+Command+W' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        command('undo', 'Undo'),
        command('redo', 'Redo'),
        separator,
        { label: 'Cut', role: 'cut' },
        { label: 'Copy', role: 'copy' },
        { label: 'Paste', role: 'paste' },
        { label: 'Select All', role: 'selectAll' },
        separator,
        command('openGlobalSearch', 'Find in Files'),
      ],
    },
    {
      label: 'View',
      submenu: [
        command('openCommands', 'Command Palette'),
        command('openSearch', 'Search'),
        command('toggleSidebar', 'Sidebar'),
        command('toggleExplorer', 'Explorer'),
        command('openBoard', 'Board'),
        command('openArchitecture', 'Architecture'),
        command('openGitHistory', 'Git History'),
        command('openReview', 'Review Changes'),
        separator,
        {
          label: 'Enter Full Screen',
          role: 'togglefullscreen',
          accelerator: 'Control+Command+F',
        },
      ],
    },
    {
      label: 'Session',
      submenu: [
        command('nextSession', 'Next Session'),
        command('previousSession', 'Previous Session'),
        command('lastSession', 'Last Session'),
        separator,
        command('openSoonestRequest', 'Open Request That Needs You'),
        command('navFocusTerminal', 'Focus Terminal'),
      ],
    },
    {
      // The role makes macOS append the open windows.
      label: 'Window',
      role: 'window',
      submenu: [
        { label: 'Minimize', role: 'minimize' },
        { label: 'Zoom', role: 'zoom' },
        separator,
        { label: 'Bring All to Front', role: 'front' },
      ],
    },
    {
      label: 'Help',
      role: 'help',
      submenu: [
        { label: "What's New", click: run('openReleaseNotes') },
        { label: 'Conduit on GitHub', click: () => actions.openExternal(REPO_URL) },
        {
          label: 'Report an Issue',
          click: () => actions.openExternal(`${REPO_URL}/issues/new`),
        },
      ],
    },
  ];
}

export function createAppMenu<M>({ Menu, actions, appName }: AppMenuDeps<M>): AppMenuSurface {
  let combos: MenuState['combos'] = {};
  let shown = '';
  let disposed = false;

  const show = (state: MenuState) => {
    // A rebuild closes a menu the user has open.
    const next = JSON.stringify(state);
    if (disposed || next === shown) return;
    shown = next;
    Menu.setApplicationMenu(Menu.buildFromTemplate(template(state, actions, appName)));
  };

  const surface: AppMenuSurface = {
    setState(state) {
      // The last window's bindings still hold with none open.
      if (state) combos = state.combos;
      show(state ?? { combos, disabled: NO_WINDOW_DISABLED });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      Menu.setApplicationMenu(null);
    },
  };
  surface.setState(null);
  return surface;
}
