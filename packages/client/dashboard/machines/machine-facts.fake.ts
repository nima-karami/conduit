import type { MachineFacts, MachineLoad } from '@conduit/protocol/network/machine-facts';
import { type CloudReply, demoCloud } from '../network.fake';

const GB = 1024 ** 3;
const DAY_MS = 86_400_000;

export const load = (processor: number, used: number, total: number): MachineLoad => ({
  processor,
  processorRecent: processor,
  memoryUsed: used * GB,
  memoryTotal: total * GB,
  starting: 0,
});

export const facts = (
  id: string,
  over: Partial<Omit<MachineFacts, 'id' | 'added'>> & { days?: number | null } = {},
): MachineFacts => {
  const { days = 30, ...rest } = over;
  return {
    id,
    added: days === null ? null : Date.now() - days * DAY_MS,
    icon: null,
    capacity: null,
    load: null,
    ...rest,
  };
};

/** A Cloud that knows these machines, takes a new icon, and answers the rest as `cloud` does. */
export function cloudWithFacts(
  known: readonly MachineFacts[],
  cloud: CloudReply = demoCloud,
): CloudReply {
  let now = [...known];
  return (route, request) => {
    if (route === 'GET machines') return { ok: true, value: { machines: now } };
    if (route === 'PUT machines/:id/icon') {
      const { icon } = request.body as { icon: MachineFacts['icon'] };
      now = now.map((one) => (one.id === request.params?.id ? { ...one, icon } : one));
      return { ok: true, value: {} };
    }
    return cloud(route, request);
  };
}
