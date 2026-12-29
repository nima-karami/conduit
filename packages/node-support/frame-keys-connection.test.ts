import type { FrameKeys } from '@conduit/protocol/network/seal';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listen, online } from '../test-support/network/peer-tests';
import {
  createTestCloud,
  type TestCloud,
  type TestDevice,
} from '../test-support/network/test-cloud';
import { nodeFrameKeys } from './frame-keys';

let cloud: TestCloud;
beforeEach(async () => {
  cloud = await createTestCloud();
});
afterEach(() => cloud.close());

/** The device with Node's keys for frames, and how many it sealed and opened with them. */
async function withNode(device: TestDevice) {
  const frames = nodeFrameKeys(await crypto.subtle.exportKey('jwk', device.keys.signKey));
  const sealed = vi.spyOn(frames.signer, 'sign');
  let opened = 0;
  const counted: FrameKeys = {
    ...frames,
    async connection() {
      const { encrypt, opener } = await frames.connection();
      return {
        encrypt,
        opener: {
          ...opener,
          decrypt(ciphertext) {
            opened++;
            return opener.decrypt(ciphertext);
          },
        },
      };
    },
  };
  return {
    device: { ...device, keys: { ...device.keys, frames: counted } },
    used: () => ({ sealed: sealed.mock.calls.length, opened }),
  };
}

it.each([
  ['a browser', false],
  ['another machine', true],
])('carries messages between an engine and %s', async (_, both) => {
  const ana = cloud.person('Ana');
  const engine = await withNode(await cloud.device(ana.id, 'engine'));
  const laptop = await cloud.device(ana.id, 'client');
  const other = both ? await withNode(laptop) : null;
  const client = cloud.connect(other?.device ?? laptop);
  const host = cloud.connect(engine.device);
  const accepted = listen(host);
  await online(client, host);
  // Each channel has eight frames on their way at most, so many channels at once make a burst.
  const channels = await Promise.all(
    Array.from({ length: 20 }, (_, i) => client.open(engine.device.id, 'terminal', `t${i}`)),
  );
  const back: string[] = [];
  channels[0].onMessage((body) => {
    back.push(body);
  });
  const texts = Array.from({ length: 24 }, (_, i) => `${i} ${'é'.repeat(i * 100)}`);
  await Promise.all(channels.flatMap((channel) => texts.map((text) => channel.send(text))));
  expect(accepted).toHaveLength(20);
  for (const { got } of accepted) expect(got).toEqual(texts);
  await accepted[0].channel.send('back');
  expect(back).toEqual(['back']);

  for (const side of other ? [engine, other] : [engine]) {
    expect(side.used().sealed).toBeGreaterThan(20);
    expect(side.used().opened).toBeGreaterThan(20);
  }
});
