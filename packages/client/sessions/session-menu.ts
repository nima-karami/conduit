import { SNOOZE_MS } from '@conduit/workspace/attention';
import { pointKey } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type { PolicyUiState, ProfileId } from '@conduit/workspace/conduit-mcp/policy-types';
import type { Handle, McpUnavailableReason } from '@conduit/workspace/conduit-mcp/types';
import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import type { ReactNode } from 'react';
import type { MenuActivation, MenuEntry, MenuItem } from '../components/context-menu';
import { displayHandleNow } from '../messages/display-handle';
import type { CardMcpStatus } from '../messages/mcp-card-status';
import { MCP_FIRST } from '../messages/mcp-first-strings';
import { platformWords } from '../workbench/platform-words';
import { type RemoteSession, sessionRestrictions, unavailable } from './session-access';
import { SIDEBAR_STR } from './sidebar-strings';

/**
 * The session context menu as declarative entries (docs/plans/2026-11-02-sidebar-agent-tree.plan.md
 * "Session menu seam"). The App supplies a snapshot and callbacks already bound to the session;
 * guards such as close confirmations and MCP gates stay in those callbacks.
 */

export type SessionMenuAction =
  | 'select'
  | 'split'
  | 'relaunch'
  | 'releaseControl'
  | 'snooze'
  | 'approval'
  | 'timed'
  | 'messages'
  | 'pauseMcp'
  | 'setupMcp'
  | 'pin'
  | 'rename'
  | 'duplicate'
  | 'moveSpace'
  | 'copyHome'
  | 'copyName'
  | 'reveal'
  | 'close'
  | 'closeSubAgents'
  | 'closeOthers'
  | 'closeAll';

export function canOpenSessionPermissions(
  sessionId: string,
  ownedSessions: readonly { id: string }[],
  policySessions: Readonly<Record<string, unknown>> | undefined,
): boolean {
  return (
    ownedSessions.some((session) => session.id === sessionId) &&
    policySessions?.[sessionId] !== undefined
  );
}

/** Why messaging works or does not for this session, as the old card's badge said it. */
export type SessionMcpLink = CardMcpStatus | { kind: 'unavailable'; reason: McpUnavailableReason };

function mcpLinkTip(link: SessionMcpLink): string {
  if (link.kind === 'connected') return MCP_FIRST.connectedTip(displayHandleNow(link.handle));
  if (link.kind === 'unavailable') return MCP_FIRST.unavailable[link.reason];
  return link.install === 'installed'
    ? MCP_FIRST.notConnectedInstalledTip(link.cli)
    : MCP_FIRST.notConnectedTip(link.cli);
}

export interface SessionMenuInput {
  revealFolder?: boolean;
  remote?: RemoteSession;
  closeReasons?: Partial<Record<'closeAll' | 'closeOthers' | 'closeSubAgents', string | undefined>>;
  /** Names the file manager in the reveal item. */
  platform: HostPlatform;
  name: string;
  maySplit: boolean;
  canRelaunch: boolean;
  /** This window is in control, and others can be. */
  canRelease?: boolean;
  pinned: boolean;
  hasApproval: boolean;
  /** A reason or a pending ask: there is something to silence. Absent reads as false. */
  snoozable?: boolean;
  /** Epoch ms a live snooze ends, for its remaining time. */
  snoozedUntil?: number;
  /** The clock snoozedUntil is read against; defaults to now. */
  now?: number;
  waitingTimers: number;
  /** When the next armed message is sent. */
  timedNext?: string;
  hasMcp: boolean;
  /** The pause entry names the handle; null while the session has none. */
  mcpHandle: Handle | null;
  mcpPaused: boolean;
  permissionsSubmenu?: () => MenuItem[];
  /** The session's machine hasn't said its rules yet. */
  permissionsUnread?: boolean;
  /** The row's role and change count, shown beside Permissions (canvas E1). */
  mcpPermissions?: SessionPermissionSummary | null;
  mcpSetupNeeded: boolean;
  mcpLink?: SessionMcpLink | null;
  otherCount: number;
  allCount: number;
  /** Descendants under this row in the agent tree; the subagents entry shows only when > 0. */
  subAgentCount?: number;
  moveUnder?: MenuEntry;
  windowMoves: readonly MenuItem[];
  icons: Readonly<Record<SessionMenuAction | 'mcpTools', ReactNode>>;
  actions: Readonly<Record<SessionMenuAction, (activation?: MenuActivation) => void>>;
}

// The action count reflects eligible sessions, which can be fewer than the selection.
export function buildSelectionMenu(input: {
  count: number;
  closeReason?: string;
  startReason?: string;
  icon: ReactNode;
  onClose: () => void;
  relaunch?: { count: number; icon: ReactNode; run: () => void };
}): MenuItem[] {
  const { relaunch } = input;
  return [
    ...(relaunch && relaunch.count > 0
      ? [
          {
            label: SIDEBAR_STR.menu.relaunchSelected(relaunch.count),
            icon: relaunch.icon,
            onClick: relaunch.run,
            ...unavailable(input.startReason),
          },
        ]
      : []),
    {
      label: SIDEBAR_STR.menu.closeSelected(input.count),
      icon: input.icon,
      danger: true,
      onClick: () => input.onClose(),
      ...unavailable(input.closeReason),
    },
  ];
}

export function buildSessionMenu(input: SessionMenuInput): MenuEntry[] {
  const { icons, actions } = input;
  const M = SIDEBAR_STR.menu;
  const { control, start, owner, local } = sessionRestrictions(input.remote);
  const reasons: Partial<Record<SessionMenuAction, string | undefined>> = {
    rename: control,
    duplicate: start,
    relaunch: start,
    timed: control,
    moveSpace: owner,
    reveal: local,
    close: control,
    closeOthers: control,
    closeAll: control,
    closeSubAgents: control,
    pauseMcp: control,
    setupMcp: owner,
    ...input.closeReasons,
  };
  const item = (
    action: SessionMenuAction,
    label: string,
    extra: Partial<Omit<MenuItem, 'label' | 'icon' | 'onClick'>> = {},
  ): MenuItem => ({
    label,
    icon: icons[action],
    onClick: (activation) => actions[action](activation),
    ...extra,
    ...unavailable(reasons[action]),
  });

  // Go to and Pin are the row's own click and hover button, here too so keyboard and touch
  // reach them (spec §6 relocation table).
  const head = [item('select', M.goTo), item('pin', input.pinned ? M.unpin : M.pin)];

  const lifecycle: MenuItem[] = [];
  if (input.maySplit) lifecycle.push(item('split', M.split));
  if (input.canRelaunch) lifecycle.push(item('relaunch', M.relaunch));
  if (input.canRelease) lifecycle.push(item('releaseControl', M.releaseControl));

  // What the old card carried as badges and buttons: the waiting ask, Snooze and the timers.
  const attention: MenuItem[] = [];
  if (input.hasApproval) attention.push(item('approval', M.approval));
  if (input.snoozable) {
    const left =
      input.snoozedUntil === undefined
        ? 0
        : Math.ceil((input.snoozedUntil - (input.now ?? Date.now())) / 60_000);
    attention.push(
      item('snooze', M.snooze(SNOOZE_MS / 60_000), left > 0 ? { detail: M.snoozedLeft(left) } : {}),
    );
  }
  attention.push(
    item(
      'timed',
      M.timed,
      input.waitingTimers > 0
        ? { detail: M.timedWaiting(input.waitingTimers) }
        : { detail: input.timedNext },
    ),
  );

  const messaging: MenuEntry[] = [];
  // The old card's connection badge, in words: it explains and never acts.
  if (input.mcpLink)
    messaging.push({
      label: mcpLinkTip(input.mcpLink),
      icon: icons.messages,
      disabled: true,
      onClick: () => {},
    });
  if (input.hasMcp && input.mcpHandle !== null) {
    const handle = input.mcpHandle;
    messaging.push(
      item('messages', MCP_FIRST.openMessages),
      item(
        'pauseMcp',
        MCP_FIRST[input.mcpPaused ? 'resumeNotices' : 'pauseNotices'](displayHandleNow(handle)),
      ),
    );
  }
  if (!owner && input.permissionsSubmenu)
    messaging.push({
      label: PERM.permissions,
      icon: icons.mcpTools,
      detail: input.mcpPermissions
        ? PERM.detail(input.mcpPermissions.roleName, input.mcpPermissions.changes)
        : undefined,
      submenu: input.permissionsSubmenu,
    });
  else if (owner || input.permissionsUnread)
    messaging.push({
      label: PERM.permissions,
      icon: icons.mcpTools,
      title: owner ?? 'Loading permissions',
      disabled: true,
      onClick: () => {},
    });
  if (input.mcpSetupNeeded) messaging.push(item('setupMcp', MCP_FIRST.setupCommand));

  const groups: MenuEntry[][] = [
    head,
    lifecycle,
    attention,
    messaging,
    [
      item('rename', M.rename),
      item('duplicate', M.duplicate),
      item('moveSpace', M.moveSpace),
      ...input.windowMoves,
      ...(input.moveUnder ? [{ ...input.moveUnder, ...unavailable(control) }] : []),
    ],
    [
      item('copyHome', M.copyHome),
      item('copyName', M.copyName),
      ...(input.revealFolder === false
        ? []
        : [item('reveal', platformWords(input.platform).reveal)]),
    ],
    [
      item('close', M.close, { danger: true }),
      ...(input.subAgentCount
        ? [item('closeSubAgents', M.closeSubAgents(input.subAgentCount), { danger: true })]
        : []),
      item('closeOthers', M.closeOthers, { danger: true, disabled: input.otherCount === 0 }),
      item('closeAll', M.closeAll, { danger: true }),
    ],
  ];
  // Each group after the first opens with a divider; an empty group adds none.
  return groups
    .filter((g) => g.length > 0)
    .flatMap((g, i) =>
      g.map((it, j) => (i > 0 && j === 0 ? { ...it, separatorBefore: true } : it)),
    );
}

const PERM = MCP_FIRST.permissionsMenu;

export interface SessionPermissionSummary {
  profileId: ProfileId;
  roleName: string;
  /** The session's own changes; inherited assignments count as none, as in Permissions › Agents. */
  changes: number;
}

export function sessionPermissionSummary(
  policy: Pick<PolicyUiState, 'sessions' | 'assignments' | 'profiles'> | undefined,
  sessionId: string,
): SessionPermissionSummary | null {
  const row = policy?.sessions[sessionId];
  if (!policy || !row) return null;
  const key = pointKey({ kind: 'session', sessionId });
  const own = policy.assignments.find((entry) => pointKey(entry.point) === key)?.assignment;
  return {
    profileId: row.profileId,
    roleName: policy.profiles.find((p) => p.id === row.profileId)?.name ?? row.profileName,
    changes: own?.exceptions.length ?? 0,
  };
}

/**
 * The Permissions submenu (canvas E1). Every pick lands in Permissions › Agents on this agent's drawer:
 * a role or a reset is staged and opened at Review, never applied from the menu (spec §2).
 */
export function buildPermissionsSubmenu(input: {
  name: string;
  roles: readonly { id: ProfileId; name: string }[];
  summary: SessionPermissionSummary;
  /** Nothing can be staged: role and reset rows are disabled, Customize… still opens the drawer. */
  readOnly?: boolean;
  onPick(id: ProfileId): void;
  onReset(): void;
  onCustomize(): void;
}): MenuItem[] {
  const { summary } = input;
  return [
    { label: PERM.roleFor(input.name), key: 'role-for', disabled: true, onClick: () => {} },
    ...input.roles.map(
      (role): MenuItem => ({
        label: role.name,
        key: `role:${role.id}`,
        checked: role.id === summary.profileId,
        radio: true,
        disabled: input.readOnly === true,
        onClick: () => input.onPick(role.id),
      }),
    ),
    ...(summary.changes > 0
      ? [
          {
            label: MCP_FIRST.changesFrom(summary.changes, summary.roleName),
            key: 'changes',
            disabled: true,
            separatorBefore: true,
            onClick: () => {},
          },
          {
            label: PERM.resetToRole,
            key: 'reset',
            disabled: input.readOnly === true,
            onClick: input.onReset,
          },
        ]
      : []),
    {
      label: PERM.customize,
      key: 'customize',
      separatorBefore: true,
      onClick: input.onCustomize,
    },
  ];
}
