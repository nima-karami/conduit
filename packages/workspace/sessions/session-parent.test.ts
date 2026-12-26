import { expect, it } from 'vitest';
import { qualify } from '../contracts/machine-id';
import { parentOf } from './session-parent';

const LINUX = '11111111-1111-4111-8111-111111111111';
const here = { handle: 'claude-1', sessionId: 'lead' };
const there = { handle: 'far', machineId: LINUX };

it('is the opener until someone moves the session', () => {
  expect(parentOf({})).toBeNull();
  expect(parentOf({ openedBy: here })).toEqual({ machine: null, session: 'lead' });
  expect(parentOf({ openedBy: there })).toEqual({ machine: LINUX, session: 'far' });
});

it('is where the session was moved, whoever opened it', () => {
  expect(parentOf({ openedBy: here, treeParentId: 'next' })).toEqual({
    machine: null,
    session: 'next',
  });
  expect(parentOf({ openedBy: here, treeParentId: qualify(LINUX, 'far') })).toEqual({
    machine: LINUX,
    session: 'far',
  });
  expect(parentOf({ openedBy: there, treeParentId: null })).toBeNull();
});
