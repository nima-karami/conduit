// User-facing strings for the Messages tab, card badges and the attention chip: one place for the
// future i18n seam (docs/specs/archive/2026-10-25-conduit-mcp-server.md §10).

import type {
  AgentCli,
  ProjectEntryState,
  ProjectScope,
  UserInstallState,
} from '../src/conduit-mcp/install-types';
import { CLI_DISPLAY_NAME } from '../src/conduit-mcp/install-types';
import type {
  Access,
  CliKind,
  Move,
  PolicyField,
  Reach,
  ToolGroup,
  ToolName,
  When,
} from '../src/conduit-mcp/tool-policy';
import type {
  McpAttentionReason,
  McpUnavailableReason,
  MessageKind,
  Priority,
  RecipientStatus,
  ToolErrorCode,
} from '../src/conduit-mcp/types';
import type { AskSummary, McpGateState } from '../src/conduit-mcp/ui-types';
// Only the tools whose On bypasses every prompt get a line under their row (spec §8).
import { machineSharingNotice } from '../src/contracts/machines';
import { countNoun } from '../src/menu-selection';
import { plural } from '../src/plural';
import { formatComboInline } from './shortcuts';

const ON_WARNING: Partial<Record<ToolName, string>> = {
  open_terminal: 'Runs without asking. Codex never asks on its own.',
  close_session: 'Runs without asking: closes sessions and deletes their scrollback.',
};

const UNAVAILABLE_CAUSE: Record<McpUnavailableReason, string> = {
  'cmd-metachar': 'its launch command can’t carry the server safely',
  'unquotable-path': 'a server path can’t be quoted for this shell',
  'messaging-off': 'messaging is turned off',
  'endpoint-down': 'the message server isn’t running',
  'launch-io': 'its launch files couldn’t be written',
  'cursor-not-connected': 'Install Conduit for Cursor in Settings → MCP',
};

const SETTINGS_TOGGLE = 'Let agents message each other and you';

// What the user types; the restart hint names it.
const CLI_COMMAND: Record<AgentCli, string> = {
  claude: 'claude',
  codex: 'codex',
  cursor: 'agent',
  opencode: 'opencode',
};

const INSTALL_ERROR_TEXT: Readonly<Record<string, string>> = {
  EJSON: 'it isn’t valid JSON',
  EJSONC: 'it has comments Conduit can’t keep',
  ETOML: 'it isn’t valid TOML',
  EUNEDITABLE: 'the server is defined in a form Conduit can’t edit',
  EGUARD: 'the edit didn’t check out, so nothing was written',
  EBUSY: 'the file changed while Conduit was writing it',
  ESTATE: 'it changed since it was last read',
  EPROJECT: 'that folder isn’t open in Conduit',
  EACCES: 'permission denied',
  EPERM: 'permission denied',
  ENOSPC: 'the disk is full',
  // The host's catch-all and the renderer's rejected-invoke stand-in; the code itself stays in a title.
  EINVAL: 'something went wrong',
};
const PROJECT_SCOPE = { project: 'Project', local: 'Local' } satisfies Record<ProjectScope, string>;
const installErrorText = (code: string): string => INSTALL_ERROR_TEXT[code] ?? code;
const scopeThreadCount = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'thread' : 'threads'}`;

const BUILT_IN_ROLE_DESCRIPTION: Record<string, string> = {
  observer: 'For observing and communicating, with other actions denied.',
  worker: 'The standard tool policy for day-to-day work.',
  lead: 'For coordinating work, with broader access to sessions and machines.',
};

export const MCP_TAB_ORDER = ['settings', 'roles', 'agents', 'grants', 'activity'] as const;
export type McpTabId = (typeof MCP_TAB_ORDER)[number];

export const AGENT_SETUP_STR = {
  title: 'Agent setup',
  first: 'Set up your agent CLIs so agents know their Conduit session from the start.',
  done: 'All found agent CLIs are set up.',
  disconnected: 'Connect to Conduit to see setup.',
  empty: 'No agent CLIs found on this computer.',
  count: (count: number, total: number) =>
    count === 1 ? '1 agent CLI needs setup.' : `${count} of ${total} agent CLIs need setup.`,
  setupAll: 'Set up all',
  setup: 'Set up',
  update: 'Update',
  remove: 'Remove',
  removeMenu: 'Remove…',
  removeAll: 'Remove all Conduit setup…',
  replace: 'Replace',
  replaceMenu: 'Replace…',
  adopt: 'Use this Conduit',
  show: 'Show all CLIs',
  hide: 'Hide CLIs that were not found',
  check: 'Check again',
  checking: 'Checking…',
  menu: 'More agent setup actions',
  rowMenu: (name: string) => `More actions for ${name}`,
  copyPath: 'Copy path',
  actionFor: (action: string, name: string) => `${action} Conduit for ${name}`,
  itemAction: (action: string, name: string, item: string) => `${action} — ${name} ${item}`,
  attention: 'needs attention',
  review: 'Review agent setup',
  planning: 'Reading agent configs…',
  working: 'Working…',
  failed: 'Couldn’t read or update the agent configs.',
  unchanged: 'Everything is already set up.',
  retry: 'Try again',
  reviewAgain: 'Review again',
  changed: 'The file changed since you reviewed it. Review again.',
  result: (count: number) =>
    `Set up ${count} agent ${count === 1 ? 'CLI' : 'CLIs'}. Start a new agent session to use it.`,
  removeResult: (count: number) =>
    `Removed setup for ${count} agent ${count === 1 ? 'CLI' : 'CLIs'}.`,
  failedItem: (path: string, code: string) => `Couldn’t update ${path}: ${code}`,
  partial: (count: number, total: number) => `Completed ${count} of ${total} agent CLIs.`,
  backup: (file: string) => `Backup: ${file}`,
  owner: (file: string) => `Installed by: ${file}`,
  unsupportedItems: (labels: string) => `${labels} · will skip (Not supported)`,
  permission: 'Allow Conduit MCP tools',
  codexTrust: 'Codex asks you to trust it once: run /hooks in Codex.',
  codexRemove: 'Codex will ask you to trust hooks after Conduit’s again (/hooks).',
  cancel: 'Cancel',
  close: 'Close',
  labels: { mcp: 'MCP entry', skill: 'Skill', hook: 'Session-start hook' },
  state: {
    current: 'Up to date',
    outdated: 'Out of date',
    edited: 'Out of date (edited)',
    missing: 'Not installed',
    'other-conduit': 'Installed by another Conduit',
    foreign: 'Not Conduit’s',
    unreadable: 'Configuration error',
    unsupported: 'Not supported',
    'not-found': 'Not found',
  },
  action: { add: 'will add', update: 'will update', remove: 'will remove', skip: 'will skip' },
} as const;

export const MCP_STR = {
  tab: 'Messages',
  sections: {
    title: 'MCP',
    subtitle: 'How agents talk to Conduit, and what they are allowed to do.',
    tablistLabel: 'MCP sections',
    tabs: {
      settings: 'Settings',
      roles: 'Roles',
      agents: 'Agents',
      grants: 'Grants',
      activity: 'Activity',
    } satisfies Record<McpTabId, string>,
    roles: {
      title: 'Roles',
      intro: 'A role is a named set of tool permissions. Duplicate a built-in to make your own.',
      newRole: 'New role',
      columns: { role: 'Role', type: 'Type', usedBy: 'Used by', library: 'Library' },
      builtIn: 'Built-in',
      custom: 'Custom',
      newAgentsStartHere: 'New agents start here',
      usedByCount: (n: number) => plural(n, 'agent'),
      usedBy: (n: number) => `Used by ${plural(n, 'agent')}`,
      viewAgents: 'View agents',
      pill: { allowed: 'Allowed', mixed: 'Mixed', denied: 'Denied' },
      builtInDescription: BUILT_IN_ROLE_DESCRIPTION,
      customDescription: 'Custom role.',
      builtInNote: "Built-in tool rules can't be edited. Duplicate this role to change them.",
      duplicateRole: 'Duplicate role',
      duplicate: 'Duplicate',
      edit: 'Edit',
      delete: 'Delete',
      deleteRole: 'Delete role',
      closeDrawer: 'Close',
      closeGlyph: '✕',
      editor: {
        title: (name: string) => `Edit role · ${name}`,
        appliesEverywhere: 'Changes apply wherever this role is assigned.',
        decisions: 'Decisions',
      },
      review: {
        title: 'Review role changes',
        back: 'Back',
        confirm: 'Confirm and save',
        saving: 'Saving…',
      },
      deletion: {
        sectionLabel: 'Delete role',
        heading: (name: string) => `Delete ${name}`,
        replacementLabel: 'Replacement role',
        choose: 'Choose a role…',
        cancel: 'Cancel',
        back: 'Back',
        review: 'Review deletion',
        confirm: 'Confirm deletion',
        working: 'Working…',
      },
      decision: { allow: 'Allow', ask: 'Ask', deny: 'Deny' },
      moreOptions: 'More options',
      screenCondition: 'Screen condition',
    },
    agents: {
      machineAgents: (machine: string) => `What agents on ${machine} may do there`,
      controllerDrive: (controller: string) =>
        `Let agents from ${controller} type into sessions on this computer`,
      controllerDriveConflict: 'This link changed. Review its current settings and try again.',
      controllerDriveFailed: 'Could not save the typing permission. Try again.',
      controllerAgents: (controller: string, machine: string) =>
        `What agents from ${controller} may do on ${machine}`,
      title: 'Agents',
      empty: (role: string) => `No agents yet. New agents start with ${role}.`,
      newAgentsStartWith: 'New agents start with',
      defaultsByType: 'Defaults by agent type',
      columns: { agent: 'Agent', role: 'Role', changes: 'Changes' },
      roleFor: (title: string) => `Role for ${title}`,
      changes: (n: number) => (n > 0 ? plural(n, 'change') : 'Follows role'),
      role: 'Role',
      changesFrom: (n: number, role: string) => `${plural(n, 'change')} from ${role}`,
      resetAll: 'Reset all to role',
      changeLine: (role: string, roleDecision: string, decision: string) =>
        `${role} says ${roleDecision} → this agent: ${decision}`,
      advancedSettings: 'Advanced settings',
      editAssignment: 'Edit assignment',
      reset: 'Reset',
      resetChange: (tool: string) => `Reset ${tool} to role`,
      cancel: 'Cancel',
      review: 'Review',
      reviewReset: 'Review reset',
      back: 'Back',
      confirm: 'Confirm and save',
      subtitle: (id: string, cli: string | null) => (cli ? `${id} · ${cli}` : id),
      menu: {
        permissions: 'Permissions',
        detail: (role: string, changes: number) =>
          changes > 0 ? `${role} · ${plural(changes, 'change')}` : role,
        roleFor: (name: string) => `Role for ${name}`,
        resetToRole: 'Reset to role',
        customize: 'Customize…',
      },
      canDo: 'What this agent can do',
      closeDrawer: 'Close',
      closeGlyph: '✕',
      openInAgents: 'Open in MCP › Agents',
      nativeRecovery: {
        policyUnavailable: 'Open MCP › Agents to inspect and retry the permissions store.',
        saveFailed: 'Open MCP › Agents to inspect the permissions store, then retry the launch.',
      },
    },
  },
  firstRun: 'Agents in your sessions can message each other and you. Messages appear here.',
  noUnread: 'No unread messages',
  noMessagesInScope: 'No messages in this scope',
  noMessagesForFilter: 'No messages match this filter',
  showAll: 'Show all',
  unreadOnly: 'Unread only',
  thisAgent: 'This agent',
  scopeAll: (n: number) => `All · ${scopeThreadCount(n)}`,
  scopeNoSpace: (n: number) => `No space · ${scopeThreadCount(n)}`,
  scopeSpace: (name: string, n: number) => `Space ${name} · ${scopeThreadCount(n)}`,
  scopeThisAgent: (handle: string) => `This agent · ${handle}`,
  loadError: 'Messages couldn’t be loaded',
  retry: 'Retry',
  off: 'Messaging is turned off',
  openSettings: 'Open Settings',
  newMessage: 'New message',
  reply: 'Reply',
  allowMore: 'Allow 20 more',
  paused: (n: number) => `Paused after ${countNoun(n, 'agent message', 'agent messages')}`,
  pausedShort: 'Paused',
  // Words inside an accessible name, mid-sentence; not the visible chips' title case.
  a11y: {
    unread: 'unread',
    urgent: 'urgent',
    paused: (n: number) => `paused after ${countNoun(n, 'agent message', 'agent messages')}`,
  },
  attachmentExpired: 'Attachment expired',
  send: 'Send',
  sending: 'Sending…',
  cancel: 'Cancel',
  close: 'Close',
  openAttachment: 'Open attachment',
  unread: (n: number) => countNoun(n, 'unread message', 'unread messages'),
  urgentBadge: (n: number) => countNoun(n, 'urgent message', 'urgent messages'),
  status: {
    queued: 'Queued',
    noticed: 'Noticed',
    read: 'Read',
    undelivered: 'Undelivered',
    expired: 'Expired',
  } satisfies Record<RecipientStatus, string>,
  priority: {
    fyi: 'FYI',
    normal: 'Normal',
    urgent: 'Urgent',
  } satisfies Record<Priority, string>,
  kind: {
    inform: 'Inform',
    request: 'Request',
    question: 'Question',
    done: 'Done',
  } satisfies Record<MessageKind, string>,
  unavailable: Object.fromEntries(
    Object.entries(UNAVAILABLE_CAUSE).map(([k, cause]) => [k, `Messaging unavailable: ${cause}`]),
  ) as Record<McpUnavailableReason, string>,
  // Plan ruling 4: the card names why notices are held.
  gate: {
    open: 'Notices on',
    'pull-only': 'Notices off: this agent reads its inbox when asked',
    off: 'Notices held: messaging is off',
    paused: 'Notices held: paused',
    'not-running': 'Notices held: not running',
    settling: 'Notices held: starting up',
    'no-connection': 'Notices held: agent not connected',
    busy: 'Notices held: busy',
    quiet: 'Notices held: waiting for quiet',
    'recent-input': 'Notices held: waiting after terminal input',
    'blocking-prompt': 'Notices held: prompt on screen',
    'no-empty-input': 'Notices held: input not ready',
    draft: 'Notices held: you are typing',
    spacing: 'Notices held: spacing out notices',
    'no-echo': 'Notices held: last notice not confirmed',
  } satisfies Record<McpGateState, string>,
  attention: {
    'urgent-waiting': (h: string) => `urgent message waiting for ${h}`,
    'message-to-you': (_h: string) => 'a message for you',
    'thread-paused': (h: string) => `a thread with ${h} is paused`,
    'unread-after-renotice': (h: string) => `${h} hasn’t read a message`,
    'unsent-notice': (h: string) => `a notice was left unsent in ${h}`,
  } satisfies Record<McpAttentionReason, (handle: string) => string>,
  pauseNotices: (h: string) => `Pause notices for ${h}`,
  resumeNotices: (h: string) => `Resume notices for ${h}`,
  noticesPaused: 'Notices paused',
  // The card's subtitle carries the handle that chips and threads name (e.g. "Claude · claude-1").
  cardMeta: (subtitle: string, handle: string) => (subtitle ? `${subtitle} · ${handle}` : handle),
  openMessages: 'Open messages',
  newMessages: (n: number) => countNoun(n, 'new message', 'new messages'),
  copyBody: 'Copy body',
  copyId: 'Copy message id',
  markRead: 'Mark read',
  threadList: 'Threads',
  thread: 'Thread',
  back: 'Back to threads',
  clearFilter: 'Clear filter',
  recipients: 'To',
  noRecipients: 'No session has messaging yet',
  subject: 'Subject',
  body: 'Message',
  priorityLabel: 'Priority',
  kindLabel: 'Kind',
  composeHint: `${formatComboInline('Mod+Enter')} to send · Esc to cancel`,
  sent: 'Sent',
  sendFailed: 'Not sent',
  refused: (h: string, reason: string) => `${h}: ${reason}`,
  refusal: {
    not_in_session: 'not in a session',
    not_messageable: 'a terminal with no agent to read it',
    self_target: 'can’t message itself',
    too_large: 'too large',
    too_many: 'too many recipients',
    path_outside_roots: 'path outside the session’s folders',
    path_unreadable: 'file couldn’t be read',
    not_found: 'not found',
    unsupported_media: 'unsupported file type',
    rate_limited: 'too many messages, try again shortly',
    thread_limit: 'thread paused',
    store_unavailable: 'messages can’t be saved right now',
    messaging_off: 'messaging is turned off',
    host_unavailable: 'Conduit isn’t reachable',
    tool_disabled: 'that tool isn’t enabled for this session',
    unknown_agent: 'no agent by that name',
    path_missing: 'path not found',
    not_a_directory: 'not a folder',
    not_a_file: 'not a file',
    invalid_args: 'the request is incomplete',
    command_not_found: 'command not found',
    brief_unavailable: 'the role brief couldn’t be prepared',
    open_failed: 'Conduit couldn’t open it',
    window_not_ready: 'Conduit’s window isn’t ready yet',
    caller_not_visible: 'that tool only works while the session is on screen',
    denied: 'you declined the request',
    approval_timeout: 'the request timed out waiting for you',
    cancelled: 'the request was cancelled',
    unknown_session: 'no session by that name',
    session_exited: 'that session has exited',
    session_restarting: 'that session is restarting; try again shortly',
    out_of_reach: 'that session is outside what this tool may reach',
    move_not_allowed: 'this tool may not switch your view',
    bad_ref: 'that git ref could not be resolved',
    bad_url: 'only http and https URLs can be opened',
    not_a_repo: 'that folder is not a git repository of the session',
    attach_refused: 'that folder could not be attached',
    unsaved_changes: 'the session has unsaved files',
    spawn_unconfirmed: 'the launch could not be confirmed; close this session before trying again',
    server_stopping: 'Conduit is stopping; try again after it restarts',
    ui_timeout: 'Conduit’s window didn’t answer in time',
    peer_unreachable: 'that machine is not reachable right now; try again shortly',
    peer_incompatible: 'that machine runs a Conduit version that cannot talk to this one',
    peer_unsupported: 'that session is on another machine; this tool only works on this one',
    peer_revoked: 'the link to that machine was removed',
    outbox_full:
      'too many messages are already waiting for that machine; they go out as the link allows, so try again later',
    binary: 'the Library file is binary',
    not_permitted: 'the Library collection is unavailable to this session',
    unreachable: 'the Library machine is unreachable',
    timed_out: 'the Library machine took too long to answer',
    not_supported: 'the Library machine does not support this operation',
    capability_off: 'that machine has messages from other machines turned off',
    refused: 'that machine refused the request',
    machine_unknown: 'that machine isn’t added, and isn’t an ssh host',
    ssh_needs_person: 'ssh needs you to connect that machine once',
    ssh_unreachable: 'that machine can’t be reached right now',
    ssh_auth_failed: 'ssh refused the keys for that machine',
    remote_unsupported: 'Conduit has no build for that machine’s platform',
    remote_app_closed: 'Open or update Conduit on that Mac, then try again.',
    install_failed: 'installing Conduit on that machine failed',
    identity_changed: 'that machine’s identity changed; confirm it from Machines',
    identity_conflict: 'that address reaches a machine already added under another name',
    policy_conflict: 'that machine’s rules changed since you started editing; its copy was kept',
    policy_unavailable: 'that machine can’t change its rules right now',
    already_ended: 'that request has already been answered',
    not_controller: 'only the machine that added this one can change its rules',
  } satisfies Record<ToolErrorCode | 'capability_off', string>,
  noResponse: 'Conduit didn’t answer. Try again.',
  you: 'you',
  from: (h: string) => `from ${h}`,
  to: (hs: readonly string[]) => `to ${hs.join(', ')}`,
  attachmentBytes: (n: number) => `${new Intl.NumberFormat().format(n)} bytes`,
  attachmentUnsupported: 'This attachment can’t be shown here.',
  attachmentLoading: 'Loading attachment…',
  attachmentMissing: 'The attachment couldn’t be read.',
  noSubject: '(no subject)',
  threadGone: 'This thread is no longer available.',
  settingsTitle: 'Messaging',
  settingsToggle: SETTINGS_TOGGLE,
  settingsDesc:
    'Agents in your sessions can message each other and you through Conduit. Turning it off stops new launches from connecting.',
  // Settings Tools group and the per-session dialog share these (tool-policy spec §8, §10).
  tools: {
    description: {
      list_sessions: 'Lets an agent see the other sessions it can message.',
      list_agents: 'Lets an agent see which agents it can open.',
      wait_sessions:
        'Lets an agent block until a session finishes a turn, exits, needs you, or messages it.',
      send_message: 'Lets an agent message other sessions and you.',
      read_inbox: 'Lets an agent read the messages sent to it.',
      read_attachment: 'Lets an agent open files attached to its messages.',
      read_guide: 'Lets an agent read the Conduit guide.',
      request_input: 'Lets an agent ask you a question and wait for your answer.',
      wait_request: 'Lets an agent wait again for one of its open requests.',
      withdraw_request: 'Lets an agent withdraw one of its open requests.',
      list_requests: 'Lets an agent see its own requests and their state.',
      open_session:
        'Lets an agent start sessions from your profiles or any agent CLI on your PATH.',
      open_terminal: 'Lets an agent run any program as you, outside its own sandbox.',
      open_file: 'Lets an agent open files in your editor.',
      close_session: 'Lets an agent close sessions; a closed session loses its scrollback.',
      focus_session: 'Lets an agent switch your view to another session.',
      read_screen: 'Lets an agent read a helper session’s visible screen.',
      send_input: 'Lets an agent type into a helper session after you approve.',
      attach_folder: 'Lets an agent attach folders to sessions.',
      close_files: 'Lets an agent close tabs in its own session.',
      open_review: 'Lets an agent open Review at a commit, a range, or your working changes.',
      open_diff: 'Lets an agent show a unified diff in Review without applying it.',
      open_git_history: 'Lets an agent open the commit history at a commit or branch.',
      open_url: 'Lets an agent open web pages in a Conduit tab.',
      browse_library: 'Lets an agent browse its shared Library collections.',
      search_library: 'Lets an agent search shared skills, instructions and notes.',
      read_library: 'Lets an agent read shared Library files.',
      list_machines: 'Lets an agent see the machines you have connected and their state.',
      connect_machine:
        'Lets an agent connect a machine, and install Conduit on a new one over ssh.',
      disconnect_machine: 'Lets an agent disconnect a machine; its sessions keep running.',
    } satisfies Record<ToolName, string>,
    overrideNote: 'Change a session’s rules from its Permissions menu.',
    masterOffHint: `Turn on “${SETTINGS_TOGGLE}” to use tools`,
    dialogTitle: (label: string) => `MCP tools — ${label}`,
    relaunchHint: 'Some agents only see newly enabled tools after Relaunch',
    relaunch: 'Relaunch',
    // Picking the machine whose rules the editor below shows (CON-46 L5).
    remote: {
      machineLabel: 'Machine to edit',
      thisMachine: 'This machine',
      applied: (name: string) => `Applied on ${name}`,
      waiting: (name: string) => `Waiting for ${name}: applies when it reconnects`,
      pushing: (name: string) => `Sending to ${name}…`,
      refused: (name: string, why: string) => `${name} refused: ${why}`,
      conflict: (name: string) => `${name}'s rules changed since your edit`,
      takeTheirs: (name: string) => `Use ${name}'s rules`,
      applyMine: 'Apply mine on top',
    },
    saveFailed: 'Couldn’t save. Change it again to retry.',
    announce: (tool: string, value: string, label: string) =>
      `${tool} set to ${value} for ${label}`,
    openedBy: (handle: string) => `Opened by ${handle}`,
    // The policy editor (spec 2026-10-30-conduit-mcp-tool-policy §8–§10).
    group: {
      messaging: 'Messaging',
      requests: 'Requests',
      sessions: 'Sessions',
      editor: 'Editor & views',
      machines: 'Machines',
      library: 'Library',
    } satisfies Record<ToolGroup, string>,
    accessLabel: (tool: string) => `${tool} access`,
    fieldAria: (tool: string, field: string) => `${tool} ${field}`,
    access: { off: 'Off', ask: 'Ask', on: 'On' } satisfies Record<Access, string>,
    when: { viewing: 'While on screen', always: 'Always' } satisfies Record<When, string>,
    reach: {
      self: 'Itself',
      opened: 'Sessions it opened',
      window: 'Its window',
      any: 'Any session',
    } satisfies Record<Reach, string>,
    move: { yes: 'May switch your view', no: 'Never switch your view' } satisfies Record<
      Move,
      string
    >,
    fieldLabel: { when: 'When', reach: 'Reach', move: 'Move' } satisfies Record<
      Exclude<PolicyField, 'access'>,
      string
    >,
    conditions: 'Conditions',
    inherited: (value: string, from: string) => `Inherit (${value} · from ${from})`,
    layerName: { global: 'All CLIs', session: 'this session' },
    cliName: {
      claude: 'Claude',
      codex: 'Codex',
      cursor: 'Cursor',
      opencode: 'OpenCode',
      agent: 'Other',
    } satisfies Record<CliKind, string>,
    defaultsFor: 'Defaults for',
    cliLayerNote:
      'A session follows the CLI that connected first in it. A convenience, not a security boundary.',
    onWarning: ON_WARNING,
  },
  // The approval card, its toasts and the caller-side badge (tool-policy spec §2.4, §8, §10).
  ask: {
    region: 'Agent request',
    title: (handle: string, tool: string) => `${handle} requests ${tool}`,
    summary: {
      open_session: (s) =>
        s.command === undefined
          ? `Open a ${s.agent}${s.model === undefined ? '' : ` (model ${s.model})`} session in ${s.path}${s.machine === undefined ? '' : ` on ${s.machine}`}${s.message === undefined ? '' : `, with a first message (${s.message} chars)`}${s.focus ? '' : ', in the background'}`
          : `Run ${s.command} as a new ${s.agent} session in ${s.path}${s.machine === undefined ? '' : ` on ${s.machine}`}${s.model === undefined ? '' : ` (model ${s.model})`}${s.message === undefined ? '' : `, with a first message (${s.message} chars)`}${s.focus ? '' : ', in the background'}`,
      open_terminal: (s) =>
        `Run ${s.command} in ${s.path}${s.machine === undefined ? '' : ` on ${s.machine}`}${s.focus ? '' : ', in the background'}`,
      open_file: (s) => `Open ${s.path}${s.line === null ? '' : ` at line ${s.line}`}`,
      close_session: (s) =>
        'target' in s
          ? `Close ${s.target}`
          : `Close ${s.total} sessions: ${s.targets.join(', ')}${s.total > s.targets.length ? ` and ${s.total - s.targets.length} more` : ''}`,
      focus_session: (s) => `Switch your view to ${s.target}`,
      read_screen: (s) => `Read the screen of ${s.target}`,
      send_input: (s) => `Type into ${s.target} (${s.label}, ${s.home})`,
      attach_folder: (s) => `Attach ${s.path} to ${s.target}`,
      close_files: (s) =>
        s.all ? 'Close all of its tabs' : s.count === 1 ? 'Close 1 tab' : `Close ${s.count} tabs`,
      open_review: (s) => `Open Review for ${s.what}`,
      open_diff: (s) =>
        s.path && s.title !== s.path
          ? `Show a diff: ${s.title} (${s.path})`
          : `Show a diff: ${s.path ?? s.title}`,
      open_git_history: (s) =>
        s.ref === null ? 'Open the commit history' : `Open the commit history at ${s.ref}`,
      open_url: (s) => `Open ${s.url} in a Conduit tab`,
      list_agents: () => 'List the agents you can open',
      list_machines: () => 'List your machines',
      connect_machine: (s) =>
        s.newMachine
          ? `Add ${s.machine} and install Conduit on it over SSH. ${s.sharingNotice ?? machineSharingNotice(s.machine)}`
          : `Connect ${s.machine}`,
      disconnect_machine: (s) => `Disconnect ${s.machine}; its sessions keep running`,
    } satisfies { [K in AskSummary['tool']]: (s: Extract<AskSummary, { tool: K }>) => string },
    inputText: (s: Extract<AskSummary, { tool: 'send_input' }>) => s.text,
    inputKeys: (s: Extract<AskSummary, { tool: 'send_input' }>) => s.keys.join(', '),
    ctrlCWarning: 'May stop the program',
    reason: {
      session: 'Ask: set for this session',
      global: 'Ask: the default for all CLIs',
      cli: (cli: string) => `Ask: set for ${cli}`,
    },
    rawArgs: 'Arguments',
    approve: 'Approve',
    deny: 'Deny',
    always: 'Always for this session',
    pager: (i: number, n: number) => `${i} of ${n}`,
    announce: (handle: string, tool: string, i: number, n: number) =>
      `${handle} requests ${tool}, ${i} of ${n}`,
    prev: 'Previous request',
    next: 'Next request',
    expired: (handle: string) => `Request from ${handle} expired`,
    cancelled: (handle: string) => `Request from ${handle} was cancelled`,
    waiting: 'Waiting for your approval',
    chipReason: (handle: string) => `${handle} is waiting for your approval`,
  },
  // A tool's open that took the keyboard's place (app-control spec §2.1 "Focus").
  opened: (handle: string | undefined, what: 'Review' | 'History' | 'web page' | 'file') =>
    `${handle || 'An agent'} opened ${what}`,
  // Settings → MCP, the card indicator, the setup banner and the Messages empty state
  // (spec 2026-10-27-conduit-mcp-install §2.3–§2.6, §8).
  install: {
    tab: 'MCP',
    clisTitle: 'Agent CLIs',
    suggestTitle: 'Suggestions',
    clisDesc:
      'Adds Conduit to each CLI’s own MCP config, so agents you start in any Conduit terminal can message each other and you. Outside Conduit the server lists no tools. Uninstall here before removing Conduit.',
    // spec 2026-10-31-conduit-mcp-single-gate: installing also writes the CLI's allow rule.
    singleGate:
      'Installing also lets Conduit’s tool policy approve Conduit’s tools in that CLI, so the CLI doesn’t ask again (Cursor: once it has run once).',
    messagingNotices:
      'When a message arrives for an idle agent, Conduit types a short notice into its session. Pause notices for one session from its menu.',
    suggestToggle: 'Suggest setup when an agent CLI can’t connect',
    suggestDesc:
      'Shows a banner in a terminal where you start an agent CLI that isn’t set up for Conduit.',
    masterOffHint: 'Messaging is off; installed CLIs get no tools.',
    cliName: CLI_DISPLAY_NAME,
    cliCommand: CLI_COMMAND,
    state: {
      'not-installed': 'Not installed',
      installed: 'Installed',
      'other-conduit': 'Installed by another Conduit',
      conflict: 'Another “conduit” server',
      error: 'Configuration error',
      'not-found': 'Not found',
      checking: 'Checking…',
      pending: 'Working…',
    } satisfies Record<UserInstallState | 'checking' | 'pending', string>,
    install: 'Install',
    uninstall: 'Uninstall',
    useThis: 'Use this Conduit',
    replace: 'Replace…',
    checkAgain: 'Check again',
    tryAgain: 'Try again',
    remove: 'Remove',
    installProject: 'Install for this project',
    installAria: (cli: AgentCli) => `Install Conduit for ${CLI_DISPLAY_NAME[cli]}`,
    uninstallAria: (cli: AgentCli) => `Uninstall Conduit from ${CLI_DISPLAY_NAME[cli]}`,
    adoptAria: (cli: AgentCli) => `Use this Conduit for ${CLI_DISPLAY_NAME[cli]}`,
    replaceAria: (cli: AgentCli) => `Replace the “conduit” server for ${CLI_DISPLAY_NAME[cli]}`,
    checkAgainAria: (cli: AgentCli) => `Check ${CLI_DISPLAY_NAME[cli]} again`,
    tryAgainAria: (cli: AgentCli) => `Try again for ${CLI_DISPLAY_NAME[cli]}`,
    removeAria: (cli: AgentCli, scope: ProjectScope) =>
      `Remove the ${PROJECT_SCOPE[scope]} Conduit entry for ${CLI_DISPLAY_NAME[cli]}`,
    installProjectAria: (cli: AgentCli) =>
      `Install Conduit for ${CLI_DISPLAY_NAME[cli]} in this project`,
    actionFailed: (path: string, code: string) =>
      path
        ? `Couldn’t update ${path}: ${installErrorText(code)}`
        : `Couldn’t update: ${installErrorText(code)}`,
    errorDetail: installErrorText,
    shadowed: (scope: ProjectScope) =>
      `Overridden in this project by its ${PROJECT_SCOPE[scope]} entry`,
    unreadable: 'Couldn’t read the config. Check again.',
    actionDone: (state: string, path: string) => `${state}. ${path}`,
    codexTrustNote: 'Codex reads a project’s config only when you trust the project.',
    cursorNote: 'Cursor may ask you to allow each Conduit tool the first time it runs.',
    projectTitle: 'This project',
    projectNone: 'No Conduit entries in this project.',
    projectWarn:
      'Installing adds a config file to this project. It contains paths on this computer; don’t commit it.',
    projectScope: PROJECT_SCOPE,
    projectState: {
      ours: 'Installed',
      'other-conduit': 'Installed by another Conduit',
      conflict: 'Another “conduit” server',
      error: 'Configuration error',
    } satisfies Record<ProjectEntryState, string>,
    replaceTitle: 'Replace the “conduit” server?',
    replaceConfirm: 'Replace',
    replaceBody: (path: string, backup: string) =>
      `${path} already has a “conduit” server that isn’t Conduit. Replacing it backs the file up first, to ${backup}.`,
    connectedTip: (handle: string) => `Connected to Conduit as ${handle}`,
    notConnectedTip: (cli: AgentCli) =>
      `Not connected: install Conduit for ${CLI_DISPLAY_NAME[cli]} in Settings → MCP`,
    notConnectedInstalledTip: (cli: AgentCli) =>
      `${CLI_DISPLAY_NAME[cli]} didn’t connect to Conduit. Restart it in this terminal.`,
    bannerBody: (cli: AgentCli) =>
      `${CLI_DISPLAY_NAME[cli]} isn’t connected to Conduit. Install Conduit for ${CLI_DISPLAY_NAME[cli]} so agents you start in any terminal can message each other and you.`,
    bannerInstall: (cli: AgentCli) => `Set up ${CLI_DISPLAY_NAME[cli]}`,
    bannerInstalling: 'Installing…',
    bannerDismiss: 'Don’t suggest again',
    bannerClose: 'Close Conduit setup suggestion',
    // Cursor's command is a bare "agent", which reads as no product at all.
    bannerInstalled: (cli: AgentCli) =>
      cli === 'cursor'
        ? `Installed. Restart ${CLI_DISPLAY_NAME.cursor} Agent in this terminal to connect.`
        : `Installed. Restart ${CLI_COMMAND[cli]} in this terminal to connect.`,
    bannerOpenSettings: 'Open MCP settings',
    bannerAnnounce: (cli: AgentCli) => `Conduit setup suggestion for ${CLI_DISPLAY_NAME[cli]}`,
    bannerRegion: 'Conduit setup',
    setupCommand: 'Set up Conduit MCP…',
    setupTitle: 'Agents can message each other and you.',
    setupBody: 'Install Conduit for your agent CLIs so ones started in any terminal can join.',
    setupButton: 'Set up agent CLIs',
  },
} as const;
