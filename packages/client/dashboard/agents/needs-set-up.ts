import type { SetupStatus } from '@conduit/workspace/conduit-mcp/setup-types';
import { agentSetupStatus, callsOn } from '../../bridge';

/** `machine` is null for this computer. Null: it didn't say. */
async function setUpOn(machine: string | null): Promise<SetupStatus | null> {
  if (machine === null) return agentSetupStatus().catch(() => null);
  const reply = await callsOn(machine).config({ op: 'setup.get' });
  return reply.ok && reply.result.op === 'setup' ? reply.result.status : null;
}

/** Whether this program is on the machine and Conduit isn't set up in it, or no longer right. */
export async function needsSetUp(machine: string | null, program: string): Promise<boolean> {
  const status = await setUpOn(machine);
  const found = status?.clis.find(({ cli }) => cli === program);
  if (!status || !found?.found) return false;
  return (
    found.user.state === 'not-installed' || status.attention.some(({ cli }) => cli === program)
  );
}
