import { qualify } from '@conduit/workspace/contracts/machine-id';
import { expect, it } from 'vitest';
import { demoDirectory, MACHINES } from '../dashboard/network.fake';
import { remoteTabName, remoteTabState } from './remote-tabs';

const machine = MACHINES.laptop;
const agent = qualify(machine, 'checkout');
const directory = (online: boolean) => ({
  ...demoDirectory,
  machines: demoDirectory.machines.map((item) =>
    item.id === machine ? { ...item, online } : item,
  ),
});

it('waits while the directory is unavailable or a known machine is away', () => {
  expect(remoteTabState(agent, null, 'loading')).toBe('waiting');
  expect(remoteTabState(agent, directory(false), 'online')).toBe('waiting');
  expect(remoteTabState(agent, directory(true), 'offline')).toBe('waiting');
});

it('reopens only when the directory lists the agent on an online machine', () => {
  expect(remoteTabState(agent, directory(true), 'online')).toBe('ready');
  const gone = { ...directory(true), sessions: [] };
  expect(remoteTabState(agent, gone, 'online')).toBe('gone');
  expect(remoteTabState(agent, { ...gone, machines: [] }, 'online')).toBe('gone');
});

const onlySharedSession = (online: boolean, locked: boolean) => ({
  ...demoDirectory,
  machines: locked
    ? [{ id: machine, owner: demoDirectory.me, name: 'Laptop', access: 'locked' as const }]
    : [],
  sessions: demoDirectory.sessions
    .filter((row) => row.machine === machine && row.session === 'checkout')
    .map((row) => ({ ...row, access: 'view' as const, online, machineName: 'Laptop' })),
});

it.each([false, true])(
  'restores a shared session whose machine is hidden or locked (%s)',
  (locked) => {
    expect(remoteTabState(agent, onlySharedSession(true, locked), 'online')).toBe('ready');
  },
);

it('waits for an offline shared session and drops it if the share is taken back', () => {
  const offline = onlySharedSession(false, false);
  expect(remoteTabState(agent, offline, 'online')).toBe('waiting');
  expect(remoteTabName(agent, offline)).toBe('Laptop');
  expect(remoteTabState(agent, { ...offline, sessions: [] }, 'online')).toBe('gone');
});
