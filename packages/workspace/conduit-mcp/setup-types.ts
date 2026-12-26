import type { AgentCli, McpInstallStatus, ProjectInstall, ProjectScope } from './install-types';

export const ACTIVE_SETUP_ITEMS = ['hook', 'mcp'] as const;
// Older Engines can still report a skill or include it in an atomic setup plan.
export type SetupItem = (typeof ACTIVE_SETUP_ITEMS)[number] | 'skill';
export type SetupState =
  | 'current'
  | 'outdated'
  | 'edited'
  | 'missing'
  | 'other-conduit'
  | 'foreign'
  | 'unreadable'
  | 'unsupported';

export interface SetupItemStatus {
  state: SetupState;
  path: string;
  owner?: string;
  errorCode?: string;
}

export interface SetupHome {
  path: string;
  prefix: '~' | '%USERPROFILE%';
}

export interface SetupStatus extends McpInstallStatus {
  home: SetupHome;
  clis: (McpInstallStatus['clis'][number] & { items: Record<SetupItem, SetupItemStatus> })[];
  attention: { cli: AgentCli; item: SetupItem; state: SetupState }[];
}

export interface SetupRequest {
  action: 'setup' | 'remove' | 'replace' | 'adopt';
  cli?: AgentCli;
  item?: SetupItem;
}

export interface SetupPlan {
  id: string;
  home: SetupHome;
  permissions: { cli: AgentCli; path: string; backupPath?: string }[];
  entries: {
    cli: AgentCli;
    item: SetupItem;
    action: 'add' | 'update' | 'remove' | 'skip';
    path: string;
    reason?: SetupState;
    owner?: string;
    backupPath?: string;
  }[];
}

export type SetupResult = {
  cli: AgentCli;
  notes: string[];
} & ({ ok: true } | { ok: false; code: string; path: string });

export type ProjectSetupRequest =
  | { action: 'install'; path: string; cli: AgentCli }
  | { action: 'remove'; path: string; cli: AgentCli; entryScope: ProjectScope };

export interface ProjectSetupStatus {
  path: string;
  clis: { cli: AgentCli; found: boolean; project: ProjectInstall }[];
}
export interface ProjectSetupPlan {
  id: string;
  request: ProjectSetupRequest;
  file: string;
  permission: { path: string; backupPath?: string } | null;
}
export type ProjectSetupResult =
  | { ok: true; permissionErrorCode?: string }
  | { ok: false; code: string };
