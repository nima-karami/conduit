import type { Resource } from '@conduit/protocol/network/access';
import type { Channel } from '@conduit/protocol/network/channel';
import type { DeviceCertificate } from '@conduit/protocol/network/identity';
import { expect, it } from 'vitest';
import { type Resolver, route } from './dispatch';

const from = { kind: 'client', person: 'ben', sub: 'phone' } as DeviceCertificate;
const channel = { kind: 'rpc', name: 'workbench' } as Channel;
const start = { post: { type: 'openRepo', path: '/work', agentId: 'claude' } };
const asked = (found: Resource[] | null) => {
  const resolve: Resolver = () => found;
  return route('here', from, channel, start, resolve)?.resources;
};
const machine = (id: string): Resource => ({ kind: 'machine', id });
const space: Resource = { kind: 'space', id: 'shop' };

it('starts an agent only where the start is for this very machine', () => {
  expect(asked([machine('here'), space])).toEqual([machine('here'), space]);
  // Null is refused. A list without this machine would ask about the space alone, and that isn't enough to start here.
  expect(asked([machine('there'), space])).toBeNull();
  expect(asked([space])).toBeNull();
  expect(asked([{ kind: 'session', machine: 'here', session: 'here' }])).toBeNull();
  expect(asked([])).toBeNull();
  expect(asked(null)).toBeNull();
});

it('carries no call for the saved Library copy: it is for this computer’s own window', () => {
  const rpc = (call: string) =>
    route('here', from, channel, { id: crypto.randomUUID(), call, args: [{}] }, () => [
      machine('here'),
    ]);
  expect(rpc('library.status')).not.toBeNull();
  for (const call of ['library.copy', 'library.copyFile']) expect(() => rpc(call)).toThrow();
});
