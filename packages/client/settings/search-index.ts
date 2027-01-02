import { AGENT_SETUP_STR, MCP_SECTION_STR } from '../agent-setup/agent-setup-strings';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import type { SettingGroup, SettingRow } from './setting-groups';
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

export type SettingsRows = Partial<Record<SettingsPageId, readonly (readonly SettingGroup[])[]>>;

interface Entry {
  name: string;
  control?: SettingRow;
  page: SettingsPageId;
  tab?: PermissionsTab;
  focus?: SearchFocus;
  /** Names it had before, and words a person might look for it under. */
  words?: readonly string[];
  when?(env: SearchEnv): boolean;
}

export interface SearchHit extends Required<Pick<Entry, 'name' | 'page' | 'focus'>> {
  tab?: PermissionsTab;
  control?: SettingRow;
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

function entries(registered: SettingsRows): Entry[] {
  const controls = (id: SettingsPageId) =>
    (registered[id] ?? []).flat().flatMap(({ rows }) =>
      rows.flatMap((control) =>
        control
          ? [
              row(id, control.name, {
                words: control.words,
                control,
                focus: { setting: control.focusName ?? control.name },
              }),
            ]
          : [],
      ),
    );
  const machineControls = controls('machine');
  const machineRows = [
    row('machine', 'Name', { words: ['machine name'] }),
    row('machine', 'Remote access'),
    row('machine', 'Start with the computer'),
    row('machine', 'New agents use', { words: ['shell', 'default terminal'] }),
    row('machine', 'Sessions come back', { words: ['restore sessions on launch'] }),
    row('machine', 'Relaunch unfinished agents', {
      words: ['relaunch unfinished sessions on startup'],
    }),
    row('machine', 'Files follow the terminal’s folder', {
      words: ['track live working directory'],
    }),
    row('machine', 'Keep terminal history on disk', { words: ['save terminal scrollback'] }),
  ];
  return [
    page('account', { when: (e) => e.signedIn }),
    ...controls('account'),
    ...(registered.network ? controls('network') : [page('network', { when: (e) => e.signedIn })]),

    page('general'),
    ...controls('general'),

    page('appearance'),
    ...controls('appearance'),

    page('shortcuts', { words: ['keybindings', 'hotkeys'], when: (e) => !e.phone }),
    ...controls('shortcuts'),

    page('library', {
      words: ['collections'],
    }),

    page('about'),
    ...controls('about'),

    page('machine', { words: ['default terminal', 'scrollback', 'working directory'] }),
    ...machineRows.map((entry) => machineControls.find(({ name }) => name === entry.name) ?? entry),
    row('machine', 'Trusted folders', { words: ['trust'] }),

    page('agents', { words: ['set up', 'launchers', 'agents.json', 'usage limits'] }),
    row('agents', 'Edit as file', { words: ['agents.json', 'launchers'] }),
    row('agents', 'After a usage limit', { words: ['usage limits', 'resume automatically'] }),
    row('agents', AGENT_SETUP_STR.title, { words: ['set up', 'mcp install'] }),
    row('agents', 'Project entries'),

    page('permissions', { words: ['mcp', 'messaging', 'tools'] }),
    row('permissions', MCP_STR.settingsToggle, { words: ['mcp', 'messaging', 'tools'] }),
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
export function searchSettings(
  query: string,
  env: SearchEnv,
  registered: SettingsRows = {},
): SearchGroup[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  const groups = new Map<SettingsPageId, SearchGroup>();
  for (const entry of entries(registered)) {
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
      control: entry.control,
      page: entry.page,
      tab: entry.tab,
      focus: entry.focus ?? 'heading',
    });
  }
  return [...groups.values()];
}
