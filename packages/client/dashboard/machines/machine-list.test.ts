import type { Directory } from '@conduit/protocol/network/directory';
import { expect, it } from 'vitest';
import { demoDirectory, MACHINES, PEOPLE, withOffline } from '../network.fake';
import { accessRows, type MachineQuery, machineCards, NO_MACHINE_QUERY } from './machine-list';

const cards = (
  directory: Directory = demoDirectory,
  query: Partial<MachineQuery> = {},
  sort: 'added' | 'needs-you' | 'name' = 'added',
) => machineCards(directory, { ...NO_MACHINE_QUERY, ...query }, sort, Date.now());
const names = (list: ReturnType<typeof cards>) => list.map(({ machine }) => machine.name);

it('mine come first, then the ones shared with me, then the locked ones', () => {
  const mixed = { ...demoDirectory, machines: demoDirectory.machines.toReversed() };
  expect(names(cards(mixed))).toEqual([
    'Mac',
    'Workstation',
    'Laptop',
    'Sam’s laptop',
    'Sam’s server',
  ]);
});

it('a card carries the agents running there, the one that waits first, and none that ended', () => {
  const rows = (directory: Directory, id: string) =>
    cards(directory)
      .find(({ machine }) => machine.id === id)
      ?.agents.map(({ session }) => session.title);
  expect(rows(demoDirectory, MACHINES.workstation)).toEqual(['Payment tests', 'Deploy pipeline']);
  const ended = {
    ...demoDirectory,
    sessions: demoDirectory.sessions.map((entry) =>
      entry.session === 'payment' ? { ...entry, state: 'ended' as const } : entry,
    ),
  };
  expect(rows(ended, MACHINES.workstation)).toEqual(['Deploy pipeline']);
});

it('search finds a machine, its person or an agent on it', () => {
  expect(names(cards(demoDirectory, { text: 'work' }))).toEqual(['Workstation']);
  expect(names(cards(demoDirectory, { text: 'sam' }))).toEqual(['Sam’s laptop', 'Sam’s server']);
  expect(names(cards(demoDirectory, { text: 'cart' }))).toEqual(['Mac']);
});

it('filters by person and by being online, which a locked machine never tells', () => {
  const directory = withOffline(demoDirectory, MACHINES.mac);
  expect(names(cards(directory, { picked: { person: [PEOPLE.sam] } }))).toEqual([
    'Sam’s laptop',
    'Sam’s server',
  ]);
  expect(names(cards(directory, { picked: { state: ['offline'] } }))).toEqual(['Mac']);
  expect(names(cards(directory, { picked: { state: ['online'] } }))).not.toContain('Sam’s server');
});

it('sorts by name, or by who needs you, inside each part', () => {
  expect(names(cards(demoDirectory, {}, 'name')).slice(0, 3)).toEqual([
    'Laptop',
    'Mac',
    'Workstation',
  ]);
  expect(names(cards(demoDirectory, {}, 'needs-you'))[0]).toBe('Workstation');
});

it('who has access: the machine, a session on it, or a space with one; once per person and level', () => {
  const [shop] = demoDirectory.spaces;
  const grant = (id: string, on: object, over = {}) =>
    ({
      id,
      network: shop.network,
      to: PEOPLE.sam,
      on,
      level: 'view',
      agentsToo: false,
      by: PEOPLE.alex,
      at: 0,
      ...over,
    }) as Parameters<typeof accessRows>[1][number];
  const session = (id: string, machine = MACHINES.workstation) => ({
    kind: 'session',
    machine,
    session: id,
  });
  expect(
    accessRows(
      demoDirectory,
      [
        grant('1', session('payment')),
        grant('2', session('deploy')),
        grant('3', { kind: 'machine', id: MACHINES.workstation }, { level: 'control' }),
        grant('4', session('cart', MACHINES.mac)),
        grant('5', { kind: 'machine', id: MACHINES.mac }, { to: PEOPLE.jo }),
        grant('6', { kind: 'space', id: shop.id }, { to: PEOPLE.jo }),
        grant('7', session('gone')),
      ],
      MACHINES.workstation,
    ).map(({ person, level, to }) => [person.name, level, to]),
  ).toEqual([
    ['Sam', 'view', ['Payment tests', 'Deploy pipeline']],
    ['Sam', 'control', []],
    ['Jo', 'view', ['shop']],
  ]);
});
