import type { AgentCli, McpInstallStatus } from './install-types';

export type SetupItem = 'mcp' | 'skill' | 'hook';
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
