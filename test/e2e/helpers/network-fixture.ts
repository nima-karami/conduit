import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import { heartbeatPages } from '../../../apps/engine/network/session/heartbeat';

export { createTestCloud };

// One historical report exercises the directory at scale without spawning 499 PTYs.
// The two running Engines still report their own sessions.
export async function publishHistory(
  cloud: Awaited<ReturnType<typeof createTestCloud>>,
  person: string,
  sessions: Parameters<typeof heartbeatPages>[1],
) {
  const name = 'Previous computer';
  const device = await cloud.device(person, 'engine', name);
  const { origin } = cloud;
  const admission = await requestAdmission(
    createCloudCaller({ origin, token: async () => null }),
    origin,
    device.keys,
  );
  if (!admission.ok) throw Error(admission.error);
  const api = createCloudCaller({ origin, token: async () => admission.value.token });
  const machine = { name, version: '1', form: 'full' as const, agents: [], remoteAccess: true };
  for (const body of heartbeatPages(machine, sessions, [])) {
    const result = await api.call('POST heartbeat', { body });
    if (!result.ok) throw Error(result.error);
  }
  cloud.goOffline(device.id);
}
