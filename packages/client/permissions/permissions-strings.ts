import { plural } from '@conduit/ui/count';
import type {
  Access,
  Move,
  PolicyField,
  Reach,
  ToolGroup,
  ToolName,
  When,
} from '@conduit/workspace/conduit-mcp/tool-policy';
import { MCP_STR } from '../messages/conduit-mcp-strings';

const BUILT_IN_ROLE_DESCRIPTION: Record<string, string> = {
  observer: 'For observing and communicating, with other actions denied.',
  worker: 'The standard tool policy for day-to-day work.',
  lead: 'For coordinating work, with broader access to sessions and machines.',
};

// Only the tools whose On bypasses every prompt get a line under their row (spec §8).
const ON_WARNING: Partial<Record<ToolName, string>> = {
  open_terminal: 'Runs without asking. Codex never asks on its own.',
  close_session: 'Runs without asking: closes sessions and deletes their scrollback.',
};

export const ROLES_STR = {
  title: 'Roles',
  newRole: 'New role',
  maybeSaved: 'The machine didn’t answer. The role may have been saved.',
  maybeDeleted: 'The machine didn’t answer. The role may have been deleted.',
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
};

// Settings Tools group and the per-session dialog share these (tool-policy spec §8, §10).
export const TOOLS_STR = {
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
    open_session: 'Lets an agent start sessions from your profiles or any agent CLI on your PATH.',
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
    submit_library_proposal: 'Lets an agent propose changes for the owner to review.',
    record_friction: 'Lets an agent record an incident in the network friction log.',
    submit_worker_report: 'Lets a delegated worker send a durable report.',
    read_friction: 'Lets an agent read the friction log when a person asks about it.',
    cancel_task: 'Lets an agent cancel a task it gave to another agent.',
    search_library: 'Lets an agent search shared skills, instructions and notes.',
    read_library: 'Lets an agent read shared Library files.',
    list_machines: 'Lets an agent see the machines you have connected and their state.',
  } satisfies Record<ToolName, string>,
  overrideNote: 'Change a session’s rules from its Permissions menu.',
  masterOffHint: `Turn on “${MCP_STR.settingsToggle}” to use tools`,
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
  announce: (tool: string, value: string, label: string) => `${tool} set to ${value} for ${label}`,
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
  defaultsFor: 'Defaults for',
  cliLayerNote:
    'A session follows the CLI that connected first in it. A convenience, not a security boundary.',
  onWarning: ON_WARNING,
};
