// The only part of Settings in the first load: no React, and nothing that brings a page.
// see docs/plans/2026-12-29-settings.plan.md
import type { McpTabId } from '../agent-setup/agent-setup-strings';

export type PermissionsTab = McpTabId;

export type SettingsPageId =
  | 'account'
  | 'network'
  | 'general'
  | 'appearance'
  | 'shortcuts'
  | 'library'
  | 'about'
  | 'machine'
  | 'agents'
  | 'permissions';

export const PAGE_NAMES: Record<SettingsPageId, string> = {
  account: 'Account',
  network: 'Network',
  general: 'General',
  appearance: 'Appearance',
  shortcuts: 'Shortcuts',
  library: 'Library',
  about: 'About',
  machine: 'Machine',
  agents: 'Agents',
  permissions: 'Permissions',
};

const OF_A_MACHINE: Partial<Record<SettingsPageId, true>> = {
  machine: true,
  agents: true,
  permissions: true,
};
export const MACHINE_PAGES = Object.keys(OF_A_MACHINE) as readonly SettingsPageId[];

/** Every name a link, a history entry or a stored return place may hold, today's and before. */
export const SETTINGS_SECTIONS = [
  'account',
  'network',
  'general',
  'appearance',
  'shortcuts',
  'library',
  'about',
  'machine',
  'agents',
  'permissions',
  'limits',
  'mcp',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const PERMISSIONS_TABS: readonly PermissionsTab[] = ['roles', 'agents', 'grants', 'activity'];

export interface SettingsPlace {
  /** Absent: Settings as a whole, which on a phone is the list. */
  page?: SettingsPageId;
  tab?: PermissionsTab;
}

export function settingsPlace(section?: string, tab?: string): SettingsPlace {
  if (section === undefined) return {};
  const known = PERMISSIONS_TABS.find((id) => id === tab);
  if (section === 'mcp') return known ? { page: 'permissions', tab: known } : { page: 'agents' };
  if (section === 'limits') return { page: 'agents' };
  if (section === 'permissions')
    return known ? { page: 'permissions', tab: known } : { page: 'permissions' };
  return { page: Object.hasOwn(PAGE_NAMES, section) ? (section as SettingsPageId) : 'general' };
}

export interface SettingsEnv {
  phone: boolean;
  signedIn: boolean;
  /** Known to have no account, which signed out is the only way to local folders. */
  signedOut: boolean;
  /** A browser has no computer of its own, so it has none until one is picked. */
  hasMachine: boolean;
}

export interface SettingsGroup {
  id: 'you' | 'app' | 'machine';
  pages: SettingsPageId[];
}

export function settingsGroups(env: SettingsEnv): SettingsGroup[] {
  const groups: SettingsGroup[] = [
    { id: 'you', pages: env.signedIn ? ['account', 'network'] : [] },
    {
      id: 'app',
      pages: [
        'general',
        'appearance',
        ...(env.phone ? [] : (['shortcuts'] as const)),
        ...(env.signedOut ? (['library'] as const) : []),
        'about',
      ],
    },
    { id: 'machine', pages: env.hasMachine ? [...MACHINE_PAGES] : [] },
  ];
  return groups.filter((group) => group.pages.length > 0);
}
