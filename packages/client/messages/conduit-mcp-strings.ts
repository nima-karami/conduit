import type { ToolName } from '@conduit/workspace/conduit-mcp/tool-policy';
// User-facing strings for the Messages tab, card badges and the attention chip: one place for the
// future i18n seam (docs/specs/archive/2026-10-25-conduit-mcp-server.md §10).

import { plural } from '@conduit/ui/count';
import type {
  AgentCli,
  ProjectEntryState,
  ProjectScope,
  UserInstallState,
} from '@conduit/workspace/conduit-mcp/install-types';
import { CLI_DISPLAY_NAME } from '@conduit/workspace/conduit-mcp/install-types';
import type { CliKind } from '@conduit/workspace/conduit-mcp/tool-policy';
import type {
  McpAttentionReason,
  McpUnavailableReason,
  MessageKind,
  Priority,
  RecipientStatus,
} from '@conduit/workspace/conduit-mcp/types';
import type { AskSummary, McpGateState } from '@conduit/workspace/conduit-mcp/ui-types';
import { countNoun } from '@conduit/workspace/menu-selection';
import { formatComboInline } from '../shortcuts';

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

const inSpace = (space: string | undefined) => (space === undefined ? '' : ` in space ${space}`);
export const MCP_STR = {
  tab: 'Messages',
  sections: {
    agents: {
      maybeSaved: 'The machine didn’t answer. The change may have been saved.',
      machineAgents: (machine: string) => `What agents on ${machine} may do there`,
      hereAgents: 'What agents on this machine may do',
      controllerAgents: (controller: string, machine: string) =>
        `What agents from ${controller} may do on ${machine}`,
      title: 'Agents',
      empty: 'No agents yet',
      newAgentsStartWith: 'New agents start with',
      defaultsByType: 'Defaults by agent type',
      columns: { agent: 'Agent', role: 'Role', changes: 'Changes' },
      roleFor: (title: string) => `Role for ${title}`,
      changes: (n: number) => (n > 0 ? plural(n, 'change') : 'Follows role'),
      role: 'Role',
      changesFrom: (n: number, role: string) => `${plural(n, 'change')} from ${role}`,
      resetAll: 'Reset all to role',
      thisAgent: 'this agent',
      agentsFrom: (machine: string) => `agents from ${machine}`,
      changeLine: (role: string, roleDecision: string, who: string, decision: string) =>
        `${role} says ${roleDecision} → ${who}: ${decision}`,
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
      canDo: (who: string) => `What ${who} can do`,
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
  offline: (machine: string) => `${machine} is offline`,
  noUnread: 'No unread messages',
  noMessagesInScope: 'No messages in this scope',
  noMessagesForFilter: 'No messages match this filter',
  showAll: 'Show all',
  unreadOnly: 'Unread only',
  thisAgent: 'This agent',
  scopeAll: (n: number) => `All · ${scopeThreadCount(n)}`,
  scopeNoSpace: (n: number) => `No space · ${scopeThreadCount(n)}`,
  scopeSpace: (name: string, n: number) => `Space ${name} · ${scopeThreadCount(n)}`,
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
  composeSendShortcut: formatComboInline('Mod+Enter'),
  composeCancelShortcut: 'Esc',
  sent: 'Sent',
  sendFailed: 'Not sent',
  refused: (h: string, reason: string) => `${h}: ${reason}`,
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
  cliName: {
    claude: 'Claude',
    codex: 'Codex',
    cursor: 'Cursor',
    opencode: 'OpenCode',
    agent: 'Other',
  } satisfies Record<CliKind, string>,
  openedBy: (handle: string) => `Opened by ${handle}`,
  // The approval card, its toasts and the caller-side badge (tool-policy spec §2.4, §8, §10).
  ask: {
    region: 'Agent request',
    summary: {
      open_session: (s) =>
        s.command === undefined
          ? `Open a ${s.agent}${s.model === undefined ? '' : ` (model ${s.model})`} session${inSpace(s.space)} in ${s.path}${s.machine === undefined ? '' : ` on ${s.machine}`}${s.message === undefined ? '' : `, with a first message (${s.message} chars)`}${s.focus ? '' : ', in the background'}`
          : `Run ${s.command} as a new ${s.agent} session${inSpace(s.space)} in ${s.path}${s.machine === undefined ? '' : ` on ${s.machine}`}${s.model === undefined ? '' : ` (model ${s.model})`}${s.message === undefined ? '' : `, with a first message (${s.message} chars)`}${s.focus ? '' : ', in the background'}`,
      open_terminal: (s) =>
        `Run ${s.command}${inSpace(s.space)} in ${s.path}${s.machine === undefined ? '' : ` on ${s.machine}`}${s.focus ? '' : ', in the background'}`,
      open_file: (s) => `Open ${s.path}${s.line === null ? '' : ` at line ${s.line}`}`,
      close_session: (s) =>
        'target' in s
          ? `Close ${s.target}`
          : `Close ${s.total} sessions: ${s.targets.join(', ')}${s.total > s.targets.length ? ` and ${s.total - s.targets.length} more` : ''}`,
      focus_session: (s) => `Switch your view to ${s.target}`,
      read_screen: (s) => `Read the screen of ${s.target}`,
      send_input: (s) => `Type into ${s.target} (${s.label}, ${s.home})`,
      // The path has a line of its own.
      attach_folder: () => 'Attach a folder',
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
    } satisfies { [K in AskSummary['tool']]: (s: Extract<AskSummary, { tool: K }>) => string },
    /** A permission as a list names it, where its arguments aren't known. */
    wants: {
      list_sessions: 'List the sessions',
      read_guide: 'Read the Conduit guide',
      wait_sessions: 'Wait for sessions',
      send_message: 'Send a message',
      read_inbox: 'Read its messages',
      read_attachment: 'Open an attachment',
      request_input: 'Ask you a question',
      wait_request: 'Wait for your answer',
      withdraw_request: 'Withdraw a question',
      list_requests: 'List its questions',
      list_agents: 'List the agents it can open',
      open_session: 'Start a session',
      open_terminal: 'Run a program',
      read_screen: 'Read a screen',
      send_input: 'Type into a session',
      close_session: 'Close a session',
      focus_session: 'Switch your view',
      attach_folder: 'Attach a folder',
      open_file: 'Open a file',
      close_files: 'Close tabs',
      open_review: 'Open Review',
      open_diff: 'Show a diff',
      open_git_history: 'Open the commit history',
      open_url: 'Open a web page',
      list_machines: 'List your machines',
      browse_library: 'Browse the Library',
      search_library: 'Search the Library',
      read_library: 'Read from the Library',
      submit_library_proposal: 'Propose a Library change',
      record_friction: 'Record an incident',
      read_friction: 'Read the friction log',
      submit_worker_report: 'Send a report',
      cancel_task: 'Cancel a task',
    } satisfies Record<ToolName, string>,
    inputText: (s: Extract<AskSummary, { tool: 'send_input' }>) => s.text,
    inputKeys: (s: Extract<AskSummary, { tool: 'send_input' }>) => s.keys.join(', '),
    ctrlCWarning: 'May stop the program',
    reason: {
      session: 'Ask: set for this session',
      global: 'Ask: the default for all CLIs',
      cli: (cli: string) => `Ask: set for ${cli}`,
    },
    rawArgs: 'Arguments',
    approve: 'Allow once',
    deny: 'Deny',
    always: 'Always for this session',
    answers: 'Answer permission request',
    pager: (i: number, n: number) => `${i} of ${n}`,
    announce: (name: string, wants: string, i: number, n: number) =>
      `${name}: ${wants}, ${i} of ${n}`,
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
