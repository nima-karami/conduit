// The seams between main's native macOS surfaces and the renderer.
// See docs/specs/2026-12-18-mac-app.md §2, §4 and §5.
import type { TrayCounts } from './tray-protocol';

/** Renderer commands the application, Dock and status menus can run. Ids are SHORTCUT_ACTIONS ids. */
export const MENU_COMMAND_IDS = [
  'newSession',
  'openShell',
  'reopenClosedTab',
  'save',
  'closeTab',
  'undo',
  'redo',
  'openGlobalSearch',
  'openCommands',
  'openSearch',
  'toggleSidebar',
  'toggleExplorer',
  'openBoard',
  'openArchitecture',
  'openGitHistory',
  'openReview',
  'nextSession',
  'previousSession',
  'lastSession',
  'openSoonestRequest',
  'navFocusTerminal',
  'openSettings',
] as const;

export type MenuCommandId = (typeof MENU_COMMAND_IDS)[number];

/** Commands with no shortcut of their own. */
export type MenuOnlyCommandId = 'openAbout' | 'openReleaseNotes';

/** Sent by each renderer on load and whenever bindings or availability change. */
export interface MenuState {
  /** Effective combos in the webview/shortcuts.ts grammar. '' or absent means unbound. */
  combos: Partial<Record<MenuCommandId | 'newWindow', string>>;
  disabled: readonly MenuCommandId[];
}

export interface MenuCommand {
  command: MenuCommandId | MenuOnlyCommandId;
  /** Not chosen with a mouse button. The page has already refused keys the focus rules block. */
  byKey: boolean;
}

/** Commands main runs itself. They must work with no window open. */
export interface MacShellActions {
  newWindow(): void;
  /** Shows a window, restoring the last layout if none is open. */
  openConduit(): void;
  /** Delivers to the focused window, opening one first when none exists. */
  runCommand(command: MenuCommand): void;
  checkForUpdates(): void;
  openExternal(url: string): void;
  stopAllAgents(): void;
  quit(): void;
}

/** Each native surface main creates once on darwin and disposes on quit. */
export interface AppMenuSurface {
  /** Null when no window is focused or its renderer has not reported yet. */
  setState(state: MenuState | null): void;
  dispose(): void;
}

export interface NeedsSurface {
  setCounts(counts: TrayCounts): void;
  dispose(): void;
}
