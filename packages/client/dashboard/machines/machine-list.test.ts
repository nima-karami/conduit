import { expect, it } from 'vitest';
import { demoDirectory, MACHINES, PEOPLE } from '../network.fake';
import { accessRows, runningAgents } from './machine-list';

it('the agents running on each machine, the one that waits first, and none that ended', () => {
  const titles = (directory: typeof demoDirectory) =>
    runningAgents(directory, Date.now())
      .get(MACHINES.workstation)
      ?.map(({ session }) => session.title);
  expect(titles(demoDirectory)).toEqual(['Payment tests', 'Deploy pipeline']);
  const ended = {
    ...demoDirectory,
    sessions: demoDirectory.sessions.map((entry) =>
      entry.session === 'payment' ? { ...entry, state: 'ended' as const } : entry,
    ),
  };
  expect(titles(ended)).toEqual(['Deploy pipeline']);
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
