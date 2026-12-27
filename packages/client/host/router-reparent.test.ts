import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it } from 'vitest';
import { qualifyMessage, routeMessage } from './router';

const MAC = '22222222-2222-4222-8222-222222222222';
const LINUX = '11111111-1111-4111-8111-111111111111';
const move = (sessionIds: string[], parentId: string | null) =>
  routeMessage({ type: 'session:reparent', sessionIds, parentId, requestId: 1 });

it("sends a move to the subagent's machine, whatever machine the parent is on", () => {
  const onLinux = qualify(LINUX, 'a');
  expect(move([onLinux], qualify(LINUX, 'p'))).toMatchObject({
    machine: LINUX,
    message: { sessionIds: ['a'], parentId: 'p' },
  });
  expect(move([onLinux], qualify(MAC, 'p'))).toMatchObject({
    machine: LINUX,
    message: { sessionIds: ['a'], parentId: qualify(MAC, 'p') },
  });
  expect(move(['a'], qualify(LINUX, 'p'))).toMatchObject({
    machine: null,
    message: { sessionIds: ['a'], parentId: qualify(LINUX, 'p') },
  });
  expect(move([onLinux], null)).toMatchObject({ machine: LINUX, message: { parentId: null } });
  // That machine would take this one's short id for its own.
  expect(() => move([onLinux], 'p')).toThrow();
});

it("reads a parent from another machine's state once, not with that machine's name in front", () => {
  const state = (treeParentId: string) =>
    ({ type: 'state', sessions: [{ id: 'a', treeParentId }] }) as never;
  const read = (parent: string) =>
    (qualifyMessage(LINUX, state(parent)) as { sessions?: { treeParentId?: string }[] })
      .sessions?.[0].treeParentId;
  expect(read('p')).toBe(qualify(LINUX, 'p'));
  expect(read(qualify(MAC, 'p'))).toBe(qualify(MAC, 'p'));
});
