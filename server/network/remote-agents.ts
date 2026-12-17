import {
  AGENT_MANAGE_MIN_MINOR,
  AGENT_OP_MS,
  AGENT_START_MS,
  type AgentOp,
  type LinkFrame,
} from '../../src/contracts/link-protocol';
import type { RemoteAgentReply } from '../../src/contracts/server-protocol';

type ReplyFrame = Extract<LinkFrame, { t: 'agent.res' }>;
type Pending = {
  op: AgentOp['op'];
  cancel: () => void;
  resolve: (reply: RemoteAgentReply) => void;
};
const unreachable = {
  ok: false,
  error: 'peer_unreachable',
  message: 'The machine is not connected.',
} as const;

export function createRemoteAgents(deps: {
  peerMinor(machineId: string): number | null;
  send(machineId: string, frame: Extract<LinkFrame, { t: 'agent.req' }>): boolean | null;
  after(fn: () => void, ms: number): () => void;
}) {
  const pending = new Map<string, Map<string, Pending>>();

  function finish(machineId: string, id: string, reply: RemoteAgentReply): void {
    const requests = pending.get(machineId);
    const entry = requests?.get(id);
    if (!requests || !entry) return;
    requests.delete(id);
    if (requests.size === 0) pending.delete(machineId);
    entry.cancel();
    entry.resolve(reply);
  }

  function linkDown(machineId: string): void {
    for (const id of pending.get(machineId)?.keys() ?? []) finish(machineId, id, unreachable);
  }

  return {
    async request(machineId: string, id: string, op: AgentOp): Promise<RemoteAgentReply> {
      const minor = deps.peerMinor(machineId);
      if (minor === null) return unreachable;
      if (minor < AGENT_MANAGE_MIN_MINOR) {
        return {
          ok: false,
          error: 'peer_incompatible',
          message: 'Update Conduit on that machine to manage its agents here.',
        };
      }
      const requests = pending.get(machineId) ?? new Map<string, Pending>();
      if (requests.has(id))
        return { ok: false, error: 'unavailable', message: 'That request is already in progress.' };
      pending.set(machineId, requests);
      return new Promise((resolve) => {
        const cancel = deps.after(
          () =>
            finish(machineId, id, {
              ok: false,
              error: 'no_answer',
              message: 'The machine has not answered yet.',
            }),
          op.op === 'start' ? AGENT_START_MS : AGENT_OP_MS,
        );
        requests.set(id, { op: op.op, cancel, resolve });
        // A false send can mean the frame was queued under backpressure.
        if (deps.send(machineId, { t: 'agent.req', id, op }) === null)
          finish(machineId, id, unreachable);
      });
    },
    result(machineId: string, frame: ReplyFrame): void {
      const entry = pending.get(machineId)?.get(frame.id);
      if (!entry || (frame.ok && entry.op !== frame.result.op)) return;
      const { t: _type, id, ...reply } = frame;
      finish(machineId, id, reply);
    },
    linkDown,
    stop(): void {
      for (const machineId of pending.keys()) linkDown(machineId);
    },
  };
}
