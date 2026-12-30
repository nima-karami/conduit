import { plural } from '@conduit/ui/count';
import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import { CLI_DISPLAY_NAME } from '@conduit/workspace/conduit-mcp/install-types';
import type { ToolName } from '@conduit/workspace/conduit-mcp/tool-policy';
import type { McpUnavailableReason } from '@conduit/workspace/conduit-mcp/types';

const UNAVAILABLE_CAUSE: Record<McpUnavailableReason, string> = {
  'cmd-metachar': 'its launch command can’t carry the server safely',
  'unquotable-path': 'a server path can’t be quoted for this shell',
  'messaging-off': 'messaging is turned off',
  'endpoint-down': 'the message server isn’t running',
  'launch-io': 'its launch files couldn’t be written',
  'cursor-not-connected': 'Install Conduit for Cursor in Settings → Agents',
};

/** The texts of conduit-mcp-strings.ts that the first load needs, so that it doesn't bring the rest. */
export const MCP_FIRST = {
  unavailable: Object.fromEntries(
    Object.entries(UNAVAILABLE_CAUSE).map(([k, cause]) => [k, `Messaging unavailable: ${cause}`]),
  ) as Record<McpUnavailableReason, string>,
  pauseNotices: (h: string) => `Pause notices for ${h}`,
  resumeNotices: (h: string) => `Resume notices for ${h}`,
  openMessages: 'Open messages',
  opened: (handle: string | undefined, what: 'Review' | 'History' | 'web page' | 'file') =>
    `${handle || 'An agent'} opened ${what}`,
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
  askExpired: (handle: string) => `Request from ${handle} expired`,
  askCancelled: (handle: string) => `Request from ${handle} was cancelled`,
  connectedTip: (handle: string) => `Connected to Conduit as ${handle}`,
  notConnectedTip: (cli: AgentCli) =>
    `Not connected: install Conduit for ${CLI_DISPLAY_NAME[cli]} in Settings → Agents`,
  notConnectedInstalledTip: (cli: AgentCli) =>
    `${CLI_DISPLAY_NAME[cli]} didn’t connect to Conduit. Restart it in this terminal.`,
  setupCommand: 'Set up Conduit MCP…',
  permissionsMenu: {
    permissions: 'Permissions',
    detail: (role: string, changes: number) =>
      changes > 0 ? `${role} · ${plural(changes, 'change')}` : role,
    roleFor: (name: string) => `Role for ${name}`,
    resetToRole: 'Reset to role',
    customize: 'Customize…',
  },
  changesFrom: (n: number, role: string) => `${plural(n, 'change')} from ${role}`,
} as const;
