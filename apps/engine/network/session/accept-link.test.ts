import { randomUUID } from 'node:crypto';
import type { Channel } from '@conduit/protocol/network/channel';
import { online, settle, until } from '@conduit/test-support/network/peer-tests';
import { createTestCloud, type TestCloud } from '@conduit/test-support/network/test-cloud';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acceptChannel } from './accept';

let cloud: TestCloud;
beforeEach(async () => {
  cloud = await createTestCloud();
});
afterEach(() => cloud.close());

/** Another device asks for something, and the engine has twenty messages for it while nothing gets through. */
async function answering() {
  const ana = cloud.person('Ana');
  const laptop = await cloud.device(ana.id, 'client');
  const engine = await cloud.device(ana.id, 'engine');
  const client = cloud.connect(laptop);
  const host = cloud.connect(engine);
  const access = { may: true, changed: () => {} };
  const started: { channel?: Pick<Channel, 'send' | 'close'> } = {};
  host.accept((from, channel) =>
    acceptChannel(
      {
        machine: 'm',
        dropped: () => {},
        access: {
          blocked: () => null,
          reaches: () => access.may,
          decide: () =>
            access.may ? { ok: true, files: 'filtered' } : { ok: false, error: 'no_access' },
          apply: async () => ({ ok: true, value: undefined }),
          onChanged(listener) {
            access.changed = listener;
            return () => {};
          },
        },
        resolve: () => [{ kind: 'session', machine: 'm', session: randomUUID() }],
        open(channel) {
          started.channel = channel;
          return { handle: vi.fn(async () => {}), dispose() {}, restrict() {} };
        },
      },
      from,
      channel,
    ),
  );
  await online(client, host);
  const channel = await client.open(engine.id, 'rpc', 'workbench');
  const got: string[] = [];
  channel.onMessage((body) => void got.push(JSON.parse(body).message));
  const closed = vi.fn();
  channel.onClose(closed);
  await channel.send(JSON.stringify({ post: { type: 'readFile', path: '/a' } }));
  await until(() => started.channel !== undefined);
  const relay = cloud.stallRelay(engine.id);
  for (let i = 0; i < 20; i++)
    started.channel?.send(JSON.stringify({ message: `${i}` })).catch(() => {});
  await until(() => relay.waiting() === 6);
  await settle(50);
  return { access, relay, got, closed, channel: started.channel };
}

it('sends nothing more on the link once access has ended, not even what waited there', async () => {
  const { access, relay, got, closed } = await answering();
  access.may = false;
  access.changed();
  relay.end();
  await until(() => closed.mock.calls.length > 0);
  await settle(100);
  expect(closed).toHaveBeenCalledWith('no_access');
  // These were with the relay already.
  expect(got).toEqual(['0', '1', '2', '3', '4', '5']);
});

it.each([
  ['sends what waits before the end of its session', true, 8],
  ['stops what waits before the end of its session once access is gone', false, 6],
])('%s', async (_, may, frames) => {
  const { access, relay, got, closed, channel } = await answering();
  channel?.close('session_ended');
  access.may = may;
  access.changed();
  relay.end();
  await until(() => closed.mock.calls.length > 0);
  await settle(100);
  expect(closed).toHaveBeenCalledWith('session_ended');
  expect(got).toHaveLength(frames);
});
