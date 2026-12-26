import type { Directory } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it } from 'vitest';
import { closableSessionIds, remoteSessionLookup } from './session-access';

it('uses a session Control grant for bulk close even if the machine grant is View', () => {
  const machine = '3f8b2c1e-6a4d-4f0b-9c55-2f1d7e8a9b10';
  const controllable = qualify(machine, 'controlled');
  const viewOnly = qualify(machine, 'view-only');
  const directory = {
    machines: [{ id: machine, name: 'Tower', access: 'view' }],
    people: [],
    sessions: [{ machine, session: 'controlled', access: 'control' }],
  } as unknown as Directory;
  const remoteOf = remoteSessionLookup(directory);
  expect(remoteOf(controllable)?.level).toBe('control');
  expect(closableSessionIds([viewOnly, 'mine', controllable], remoteOf)).toEqual([
    'mine',
    controllable,
  ]);
  expect(closableSessionIds([viewOnly], remoteOf)).toEqual([]);
});
