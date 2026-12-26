import type { AgentNode } from '@conduit/workspace/agent-node';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it } from 'vitest';
import { demoDirectory, MACHINES } from '../dashboard/network.fake';
import { directoryAgents, withParentElsewhere } from './directory-agents';

const machinesOf = (thisMachine: string | null) =>
  directoryAgents(demoDirectory, thisMachine, []).map(({ remote }) => remote?.machineId);

it('leaves this computer’s agents to the window that owns them', () => {
  const all = machinesOf(null);
  expect(all).toContain(MACHINES.workstation);
  const elsewhere = machinesOf(MACHINES.workstation);
  expect(elsewhere).toEqual(all.filter((machine) => machine !== MACHINES.workstation));
});

const opened: AgentNode = {
  id: 'w',
  name: 'w',
  home: '/w',
  roots: [],
  status: 'running',
  createdAt: 0,
  lastActiveAt: 0,
};
const parent = { handle: 'parent', machineId: MACHINES.workstation };

it('names the row of a parent on another machine', () => {
  const node = { ...opened, openedBy: parent };
  expect(withParentElsewhere(node, MACHINES.workstation).treeParentId).toBe('parent');
  expect(withParentElsewhere(node, null).treeParentId).toBe(
    `machine:${MACHINES.workstation}:parent`,
  );
});

it('keeps where a person put the agent, and a parent beside it', () => {
  const placed = { ...opened, openedBy: parent, treeParentId: null };
  expect(withParentElsewhere(placed, null)).toBe(placed);
  const beside = { ...opened, openedBy: { handle: 'l-1', sessionId: 'l' } };
  expect(withParentElsewhere(beside, null)).toBe(beside);
});

it('leaves an opener whose machine has no network id as it is', () => {
  const node = { ...opened, openedBy: { handle: 'claude-1', machineId: 'old-ssh-link' } };
  expect(withParentElsewhere(node, null)).toBe(node);
});

it('knows a parent on this computer that another machine names in full', () => {
  const own = { id: 'x', treeParentId: qualify(MACHINES.workstation, 'parent') } as never;
  expect(withParentElsewhere<{ treeParentId?: string } & never>(own, MACHINES.workstation)).toEqual(
    {
      id: 'x',
      treeParentId: 'parent',
    },
  );
  expect(withParentElsewhere(own, MACHINES.mac)).toBe(own);
});
