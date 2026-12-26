import type { HcCliDeps } from '@conduit/runtime/lifecycle/hc-supervisor';
import type { InstanceNames } from '@conduit/workspace/contracts/session-identity';
import { withTimeout } from '@conduit/workspace/with-timeout';

const KILL_SUPERVISOR_TIMEOUT_MS = 20_000;

/** A socket call avoids implicitly starting a core when the supervisor's core has gone away. */
export async function killSupervisor(
  d: Pick<HcCliDeps, 'connect'>,
  names: Pick<InstanceNames, 'supervisorName'>,
): Promise<{ ok: boolean; reason?: string }> {
  const hc = d.connect();
  try {
    return await withTimeout<{ ok: boolean; reason?: string }>(
      hc.call('terminal.kill', { terminal: names.supervisorName }).then(() => ({ ok: true })),
      KILL_SUPERVISOR_TIMEOUT_MS,
      { ok: false, reason: 'supervisor kill timed out' },
    );
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    hc.close();
  }
}
