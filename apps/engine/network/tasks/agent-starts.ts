import type { Principal } from '@conduit/protocol/network/access';
import { type SessionAddress, sessionAddress } from '@conduit/protocol/network/directory';
import type { NetworkErrorCode, NetworkResult } from '@conduit/protocol/network/result';
import type { CallOutcome } from '@conduit/protocol/network/tasks';
import { parentOf } from '@conduit/workspace/session-parent';
import type { Session } from '@conduit/workspace/types';
import { RpcFault } from '../../transport/pipe';
import type { createLaunchService } from '../session/launch';
import type { AgentPort } from './agent-network';
import { refuse } from './calls';

const codes: Record<string, NetworkErrorCode> = {
  'home-missing': 'not_found',
  'unknown-agent': 'not_found',
  unknown_agent: 'not_found',
  'unknown-space': 'not_found',
  'session-ended': 'session_ended',
  'start-changed': 'conflict',
  'access-ended': 'no_access',
  'invalid-path': 'no_access',
};
/** An agent for a lead on another machine. */
export async function startForAgent(
  launch: ReturnType<typeof createLaunchService>['launch'],
  /** By its id here, or by the name of its command. */
  agentIdOf: (agent: string) => string,
  ...[who, args, request, confirmed]: Parameters<AgentPort['start']>
): Promise<CallOutcome> {
  const { path, agent, label, message, model, space } = args;
  try {
    const made = await launch(
      who,
      request,
      {
        home: path,
        agentId: agentIdOf(agent),
        ...(label === undefined ? {} : { name: label }),
        ...(message === undefined ? {} : { firstMessage: message }),
        ...(model === undefined ? {} : { model }),
        ...(space === undefined ? {} : { space }),
      },
      confirmed,
    );
    if (made.refusal) return refuse('no_access');
    const { sessionId, messageError } = made;
    return { ok: true, value: { session: sessionId, ...(messageError ? { messageError } : {}) } };
  } catch (error) {
    if (!(error instanceof RpcFault)) throw error;
    // Nobody knows yet, and the same id asks again.
    const code = codes[error.message] ?? (error.kind === 'invalid' ? 'invalid' : 'timeout');
    const message = words[error.message];
    return message ? { ok: false, error: code, message } : refuse(code);
  }
}
/** The real path of the folder a terminal opens in, held to the same folders as an agent's start. */
export async function terminalFolder(
  open: (who: Principal, path: string) => Promise<NetworkResult<string>>,
  who: Principal,
  path: unknown,
): Promise<{ ok: true; value: string } | Extract<CallOutcome, { ok: false }>> {
  if (typeof path !== 'string')
    return { ok: false, error: 'invalid', message: 'path must be a folder on that machine.' };
  const folder = await open(who, path);
  if (folder.ok) return folder;
  return folder.error === 'not_found'
    ? { ok: false, error: 'not_found', message: words['home-missing'] }
    : { ok: false, error: 'no_access', message: 'You may not open a terminal in that folder.' };
}
const words: Record<string, string> = {
  'home-missing': 'There is no such folder on that machine.',
  'unknown-agent': 'That machine has no such agent. list_machines shows the ones it has.',
  unknown_agent: 'That machine has no such agent. list_machines shows the ones it has.',
  'model-unsupported':
    "That agent doesn't take this model. Nothing was started. list_agents with machine says which agents take one.",
  'start-changed': 'That requestId was already used for something else.',
  'access-ended': 'You may not start agents there.',
  'invalid-path': 'You may not start agents in that folder.',
};

/** A session's current parent, as the directory names it. One recorded before the network has no address. */
export function parentAddress(
  session: Pick<Session, 'openedBy' | 'treeParentId'>,
  here: string,
): SessionAddress | null {
  const parent = parentOf(session);
  if (!parent) return null;
  return (
    sessionAddress.safeParse({ machine: parent.machine ?? here, session: parent.session }).data ??
    null
  );
}
