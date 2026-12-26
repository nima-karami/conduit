import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import type { NetworkPeerOptions } from '@conduit/protocol/network/peer';
import { createTestCloud } from './test-cloud';

export type TestEngine = Awaited<ReturnType<typeof startTwoEngines>>['engines'][number];
export async function startTwoEngines() {
  const cloud = await createTestCloud();
  try {
    const owner = cloud.person('Owner');
    const client = cloud.connect(await cloud.device(owner.id, 'client'));
    const publicCloud = createCloudCaller({ origin: cloud.origin, token: async () => null });
    async function engine(name: string) {
      const device = await cloud.device(owner.id, 'engine', name);
      const admission = await requestAdmission(publicCloud, cloud.origin, device.keys);
      if (!admission.ok) throw Error(admission.error);
      const api = createCloudCaller({
        origin: cloud.origin,
        token: async () => admission.value.token,
      });
      return {
        device,
        api,
        connect: (options?: Partial<NetworkPeerOptions>) => cloud.connect(device, options),
      };
    }
    const engines = await Promise.all([engine('First'), engine('Second')]);
    return { cloud, owner, client, engines, close: () => cloud.close() };
  } catch (error) {
    await cloud.close();
    throw error;
  }
}
