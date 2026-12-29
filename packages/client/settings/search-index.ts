import { themeById } from '@conduit/workspace/themes';
import { AGENT_SETUP_STR, MCP_SECTION_STR } from '../agent-setup/agent-setup-strings';
import { AUTO_SAVE_COPY } from '../editor/auto-save-copy';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { ACCOUNT_STR } from '../pages/account-strings';
import { CHROME_STR } from '../shell/chrome-strings';
import { SHORTCUT_ACTIONS } from '../shortcuts';
import {
  MACHINE_PAGES,
  PAGE_NAMES,
  type PermissionsTab,
  type SettingsPageId,
} from './settings-route';

export interface SearchEnv {
  desktop: boolean;
  browser: boolean;
  mac: boolean;
  phone: boolean;
  signedIn: boolean;
  signedOut: boolean;
  /** The machine whose pages are listed; null while there is none. */
  machine: { kind: 'local' } | { kind: 'remote'; name: string } | null;
  /** The theme decides which rows Appearance starts with. */
  theme?: string;
}

/** Where a chosen hit puts the focus: a row's `data-setting`, the selected tab, or the heading. */
export type SearchFocus = { setting: string } | 'tab' | 'heading';

interface Entry {
  name: string;
  page: SettingsPageId;
  tab?: PermissionsTab;
  focus?: SearchFocus;
  /** Names it had before, and words a person might look for it under. */
  words?: readonly string[];
  when?(env: SearchEnv): boolean;
}

export interface SearchHit extends Required<Pick<Entry, 'name' | 'page' | 'focus'>> {
  tab?: PermissionsTab;
}

export interface SearchGroup {
  heading: string;
  hits: SearchHit[];
}

const row = (page: SettingsPageId, name: string, rest: Partial<Entry> = {}): Entry => ({
  page,
  name,
  focus: { setting: name },
  ...rest,
});
const page = (id: SettingsPageId, rest: Partial<Entry> = {}): Entry => ({
  page: id,
  name: PAGE_NAMES[id],
  focus: 'heading',
  ...rest,
});

const app = (env: SearchEnv) => env.desktop;
const notBrowser = (env: SearchEnv) => !env.browser;
const local = (env: SearchEnv) => env.machine?.kind === 'local';
const remote = (env: SearchEnv) => env.machine?.kind === 'remote';

function entries(env: SearchEnv): Entry[] {
  return [
    page('account', { when: (e) => e.signedIn }),
    row('account', ACCOUNT_STR.devices, { when: (e) => e.signedIn }),
    row('account', ACCOUNT_STR.signIn, { when: (e) => e.signedIn }),
    page('network', { when: (e) => e.signedIn }),

    page('general', { words: ['autosave'] }),
    row('general', 'Auto-switch to new session'),
    row('general', 'Confirm before closing a running session'),
    row('general', 'Ask how to open files and folders from the OS', {
      words: ['finder', 'explorer', 'file manager'],
      when: app,
    }),
    row('general', 'OS notifications when a background session finishes', { words: ['notify'] }),
    row('general', CHROME_STR.settings.menuBarIcon, { when: (e) => e.mac && !e.browser }),
    row('general', AUTO_SAVE_COPY.settingLabel, { words: ['autosave'] }),
    row('general', 'Minimap'),
    row('general', 'Change markers'),
    row('general', 'Word wrap'),
    row('general', 'HTML files open as'),
    row('general', 'Changes view'),
    row('general', 'Reset layout'),
    row('general', 'Reset all settings', { words: ['reset all'] }),

    page('appearance', { words: ['accent', 'theme', 'reduce motion'] }),
    ...themeById(env.theme ?? '').options.map((option) =>
      row('appearance', option.label, { words: ['accent', 'theme'] }),
    ),
    row('appearance', 'Interface font'),
    row('appearance', 'Monospace font'),
    row('appearance', 'Interface font size'),
    row('appearance', 'Density'),
    row('appearance', 'Code surface', { words: ['background'] }),
    row('appearance', 'Code opacity', { words: ['background'] }),
    row('appearance', 'File icons'),
    row('appearance', 'Animations', { words: ['motion'] }),
    row('appearance', 'Reduce motion'),

    page('shortcuts', { words: ['keybindings', 'hotkeys'], when: (e) => !e.phone }),
    ...SHORTCUT_ACTIONS.map((action) =>
      row('shortcuts', action.description, { when: (e) => !e.phone }),
    ),

    page('library', {
      words: ['collections'],
    }),

    page('about', { words: ['version', 'license', 'log level'] }),
    row('about', 'Updates', { words: ['release notes'] }),
    row('about', CHROME_STR.update.channel, { words: ['preview', 'stable'], when: app }),
    row('about', 'License'),
    row('about', 'Repository', { words: ['source code'] }),
    row('about', 'Enable logging', { words: ['log level'], when: app }),
    row('about', 'Log level', { when: app }),
    row('about', 'Reveal logs', { when: app }),
    row('about', 'Copy diagnostics', { when: app }),

    page('machine', { words: ['default terminal', 'scrollback', 'working directory'] }),
    row('machine', 'Default terminal', { words: ['shell'] }),
    row('machine', 'Restore sessions on launch'),
    row('machine', 'Relaunch unfinished sessions on startup'),
    row('machine', 'Track live working directory'),
    row('machine', 'Save terminal scrollback', { when: remote }),
    row('machine', 'Machine name', { when: remote }),

    page('agents', { words: ['set up', 'launchers', 'agents.json', 'usage limits'] }),
    row('agents', 'agents.json'),
    row('agents', 'Launchers'),
    row('agents', 'limit-rules.json', { words: ['usage limits'] }),
    row('agents', 'Resume automatically after a usage limit'),
    row('agents', AGENT_SETUP_STR.title, { words: ['set up', 'mcp install'], when: notBrowser }),
    row('agents', MCP_STR.install.suggestToggle, { when: local }),

    page('permissions', { words: ['mcp', 'messaging', 'tools'] }),
    row('permissions', MCP_STR.settingsToggle, { words: ['mcp', 'messaging'] }),
    ...(['roles', 'agents', 'grants', 'activity'] as const).map(
      (tab): Entry => ({
        page: 'permissions',
        tab,
        name: MCP_SECTION_STR.tabs[tab],
        focus: 'tab',
      }),
    ),
  ];
}

function heading(id: SettingsPageId, env: SearchEnv): string {
  if (id === 'library' && !env.signedOut) return 'Dashboard';
  if (!MACHINE_PAGES.includes(id)) return PAGE_NAMES[id];
  const machine = env.machine?.kind === 'remote' ? env.machine.name : 'This computer';
  return `${PAGE_NAMES[id]} · ${machine}`;
}

/** What matches, grouped by page in the order of the pages. */
export function searchSettings(query: string, env: SearchEnv): SearchGroup[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  const groups = new Map<SettingsPageId, SearchGroup>();
  for (const entry of entries(env)) {
    if (MACHINE_PAGES.includes(entry.page) && !env.machine) continue;
    if (entry.when && !entry.when(env)) continue;
    const found = [entry.name, ...(entry.words ?? [])].some((text) =>
      text.toLowerCase().includes(wanted),
    );
    if (!found) continue;
    const group = groups.get(entry.page) ?? { heading: heading(entry.page, env), hits: [] };
    groups.set(entry.page, group);
    group.hits.push({
      name: entry.name,
      page: entry.page,
      tab: entry.tab,
      focus: entry.focus ?? 'heading',
    });
  }
  return [...groups.values()];
}
