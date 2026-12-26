import type { Directory } from '@conduit/protocol/network/directory';
import { expect, it } from 'vitest';
import { demoDirectory, MACHINES, PEOPLE, withOffline } from '../network.fake';
import { facts, load } from './machine-facts.fake';
import {
  ageText,
  arrange,
  type ColumnId,
  type GroupId,
  type MachineQuery,
  machineRows,
  matches,
  NO_MACHINE_QUERY,
} from './machine-table-model';

const known = new Map(
  [
    facts(MACHINES.laptop, { load: load(62, 30, 32), days: 300 }),
    facts(MACHINES.mac, { load: load(6, 9, 24), days: 45 }),
    facts(MACHINES.sams, { load: load(40, 1, 16), days: null }),
    facts(MACHINES.workstation, { days: 510 }),
    facts(MACHINES.build, { load: load(1, 1, 8), days: 1 }),
  ].map((one) => [one.id, one]),
);
const rows = (directory: Directory = demoDirectory) => machineRows(directory, known, Date.now());
const names = new Map(demoDirectory.machines.map(({ id, name }) => [id, name]));
const order = (
  column: ColumnId,
  reversed = false,
  directory?: Directory,
  group: GroupId = 'none',
) =>
  arrange(rows(directory), { column, reversed }, group).flatMap(({ keys }) =>
    keys.map((key) => names.get(key)),
  );

it('the least busy first, empty last either way, and a locked machine after all', () => {
  expect(order('processor')).toEqual([
    'Mac',
    'Sam’s laptop',
    'Laptop',
    'Workstation',
    'Sam’s server',
  ]);
  expect(order('processor', true)).toEqual([
    'Laptop',
    'Sam’s laptop',
    'Mac',
    'Workstation',
    'Sam’s server',
  ]);
});

it('offline machines come after online ones, whatever the column', () => {
  const directory = withOffline(demoDirectory, MACHINES.laptop);
  for (const column of ['name', 'processor', 'added'] as const)
    for (const reversed of [false, true])
      expect(order(column, reversed, directory).slice(-2)).toEqual(['Laptop', 'Sam’s server']);
});

it('memory by the share used, agents most first, added newest first', () => {
  expect(order('memory').slice(0, 3)).toEqual(['Sam’s laptop', 'Mac', 'Laptop']);
  // Two on each of three machines, one on Sam's.
  expect(order('agents').slice(0, 4)).toEqual(['Laptop', 'Mac', 'Workstation', 'Sam’s laptop']);
  expect(order('added')).toEqual(['Mac', 'Laptop', 'Workstation', 'Sam’s laptop', 'Sam’s server']);
});

it('a locked machine and an offline one carry no numbers', () => {
  const all = rows(withOffline(demoDirectory, MACHINES.mac));
  for (const id of [MACHINES.build, MACHINES.mac])
    expect(all.find((row) => row.key === id)?.load).toBeNull();
  expect(all.find((row) => row.key === MACHINES.build)).toMatchObject({ agents: 0, added: null });
});

it('groups by person, system and state', () => {
  const groups = (group: GroupId, directory?: Directory) =>
    arrange(rows(directory), { column: 'name', reversed: false }, group).map(({ label, keys }) => [
      label,
      keys.length,
    ]);
  expect(groups('person')).toEqual([
    ['Sam', 2],
    ['You', 3],
  ]);
  expect(groups('system')).toEqual([
    ['Linux', 3],
    ['macOS', 1],
    ['Locked', 1],
  ]);
  expect(groups('state', withOffline(demoDirectory, MACHINES.mac))).toEqual([
    ['Online', 3],
    ['Offline', 1],
    ['Locked', 1],
  ]);
});

it('search finds a machine, its person or an agent on it; filters narrow', () => {
  const found = (query: Partial<MachineQuery>) =>
    rows(withOffline(demoDirectory, MACHINES.mac))
      .filter(matches({ ...NO_MACHINE_QUERY, ...query }))
      .map((row) => row.machine.name);
  expect(found({ text: 'work' })).toEqual(['Workstation']);
  expect(found({ text: 'sam' })).toEqual(['Sam’s laptop', 'Sam’s server']);
  expect(found({ text: 'cart' })).toEqual(['Mac']);
  expect(found({ picked: { person: [PEOPLE.sam] } })).toHaveLength(2);
  expect(found({ picked: { state: ['offline'] } })).toEqual(['Mac']);
  expect(found({ picked: { program: ['Codex'] } })).not.toContain('Sam’s server');
});

it('says an age in days, months or years', () => {
  const day = 86_400_000;
  expect([0, 59, 60, 364, 365, 511].map((days) => ageText(0, days * day))).toEqual([
    '0d',
    '59d',
    '2mo',
    '12mo',
    '1y',
    '1.4y',
  ]);
});
