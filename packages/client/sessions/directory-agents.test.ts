import { expect, it } from 'vitest';
import { demoDirectory, MACHINES } from '../dashboard/network.fake';
import { directoryAgents } from './directory-agents';

const machinesOf = (thisMachine: string | null) =>
  directoryAgents(demoDirectory, thisMachine, []).map(({ remote }) => remote?.machineId);

it('leaves this computer’s agents to the window that owns them', () => {
  const all = machinesOf(null);
  expect(all).toContain(MACHINES.workstation);
  const elsewhere = machinesOf(MACHINES.workstation);
  expect(elsewhere).toEqual(all.filter((machine) => machine !== MACHINES.workstation));
});
