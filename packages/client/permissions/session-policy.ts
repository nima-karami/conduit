import { pointKey } from '@conduit/workspace/conduit-mcp/policy-profiles';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { MachinePolicies, SessionPolicy } from './machine-policies';

/** The policy a session is under: that of the machine it runs on. */
export function sessionPolicy(
  sessionId: string,
  own: SessionPolicy | undefined,
  others: MachinePolicies,
): SessionPolicy | undefined {
  const { machine } = split(sessionId);
  return machine === null ? own : (others.get(machine) ?? undefined);
}

/** Where in Settings a session's rules and Activity are: on the machine it runs on. */
export function settingsOf(sessionId: string): { machineId?: string; agentKey: string } {
  const { machine, id } = split(sessionId);
  return {
    machineId: machine ?? undefined,
    agentKey: pointKey({ kind: 'session', sessionId: id }),
  };
}
