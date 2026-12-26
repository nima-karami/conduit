import { AGENT_CLIS, CLI_DISPLAY_NAME } from '@conduit/workspace/conduit-mcp/install-types';

export const DIALOG_STR = {
  title: 'New agent',
  osTitle: 'Open in Conduit',
  agent: 'Agent',
  machine: 'Machine',
  folder: 'Folder',
  space: 'Space',
  firstMessage: 'First message',
  start: 'Start',
  cancel: 'Cancel',
  browse: 'Browse',
  addFolder: 'Add folder',
  thisComputer: 'This computer',
  machineGone: 'Machine unavailable',
  notInstalled: 'Not installed',
  notSignedIn: 'Not signed in',
  install: 'Install',
  signIn: 'Sign in',
  launchesAs: 'Launches as',
  missing: {
    not_installed: (agent: string, machine: string) => `${agent} isn’t installed on ${machine}`,
    not_signed_in: (agent: string, machine: string) => `${agent} isn’t signed in on ${machine}`,
  },
  offline: (machine: string) => `${machine} is offline`,
  remoteOff: (machine: string) => `Remote access is off on ${machine}`,
  messageLost: (agent: string) => `${agent} started, but didn’t get your first message`,
  mayHaveStarted: (agent: string, machine: string | undefined) =>
    `${agent} may have started on ${machine ?? 'this computer'}`,
  agents: 'Agents',
  spaceFailed: "Couldn't create space",
  spaceMissing: 'Not available here',
  unknownSpace: 'Unknown space',
  copy: 'Copy',
  open: 'Open session',
} as const;

/** An engine calls a program it found itself `cli:<name>`. */
export function cliName(id: string): string {
  const name = id.replace(/^(cli|shell):/, '');
  const known = AGENT_CLIS.find((cli) => cli === name);
  return known ? CLI_DISPLAY_NAME[known] : name;
}
