import { expect, it } from 'vitest';
import { parentAddress } from './agent-starts';

const HERE = '22222222-2222-4222-8222-222222222222';
const LINUX = '11111111-1111-4111-8111-111111111111';

it('publishes the current parent, not the opener', () => {
  const openedBy = { handle: 'far', machineId: LINUX };
  expect(parentAddress({ openedBy }, HERE)).toEqual({ machine: LINUX, session: 'far' });
  expect(parentAddress({ openedBy, treeParentId: 'next' }, HERE)).toEqual({
    machine: HERE,
    session: 'next',
  });
  expect(parentAddress({ openedBy, treeParentId: null }, HERE)).toBeNull();
});

it('leaves out an opener recorded before the network, which has no address', () => {
  expect(parentAddress({ openedBy: { handle: 'x', machineId: 'm-0123abcd' } }, HERE)).toBeNull();
});
