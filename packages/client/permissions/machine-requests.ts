import type { PermissionCalls } from '@conduit/workspace/contracts/machine-permissions';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';

export function machineRequests(
  call: PermissionCalls['permissions'],
): Pick<ConduitMcpApi, 'getOwnerPermissions' | 'answerPermission'> {
  return {
    async getOwnerPermissions(state, cursor) {
      const reply = await call({ op: 'requests.get', state, cursor: cursor ?? null });
      return reply.ok && reply.result.op === 'requests' ? reply.result.page : null;
    },
    async answerPermission(id, answer) {
      const reply = await call({ op: 'requests.answer', id, answer });
      if (reply.ok)
        return reply.result.op === 'answered' && reply.result.id === id
          ? { ok: true }
          : {
              ok: false,
              reason: 'not_answerable',
              message: 'The machine returned an unexpected result.',
            };
      const { error, message } = reply;
      const reason =
        error === 'ended'
          ? 'already_ended'
          : error === 'invalid_value'
            ? 'invalid_answer'
            : error === 'not_found' ||
                error === 'peer_incompatible' ||
                error === 'peer_revoked' ||
                error === 'peer_unreachable'
              ? error
              : 'not_answerable';
      return { ok: false, reason, message };
    },
  };
}
