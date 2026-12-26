import type { Directory } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARRIVAL_LIMIT_MS, createAgentArrival, SAY_AFTER_MS, whyNotHere } from './agent-arrival';

const REMOTE = qualify('00000000-0000-4000-8000-000000000001', 's9');
let held: Set<string>;
let attached: (ok: boolean) => void;
const attach = vi.fn(
  () =>
    new Promise<boolean>((done) => {
      attached = done;
    }),
);
const hide = vi.fn();
const say = vi.fn(() => hide);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  held = new Set();
});
afterEach(() => vi.useRealTimers());
const create = () => createAgentArrival({ has: (id) => held.has(id), attach, say });

it('says an agent on this computer is still loading, then opens it', async () => {
  const arrival = create();
  const opened = arrival.wait('s1');
  expect(attach).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(SAY_AFTER_MS);
  expect(say).toHaveBeenCalledExactlyOnceWith('s1');
  held.add('s1');
  arrival.changed();
  expect(await opened).toBe('here');
  expect(hide).toHaveBeenCalledOnce();
});

it('says nothing when it arrives at once', async () => {
  const arrival = create();
  const opened = arrival.wait('s1');
  held.add('s1');
  arrival.changed();
  expect(await opened).toBe('here');
  await vi.advanceTimersByTimeAsync(ARRIVAL_LIMIT_MS);
  expect(say).not.toHaveBeenCalled();
});

it('attaches an agent of another machine and waits until this window holds it', async () => {
  const arrival = create();
  const done = vi.fn();
  void arrival.wait(REMOTE).then(done);
  expect(attach).toHaveBeenCalledExactlyOnceWith(REMOTE);
  await vi.advanceTimersByTimeAsync(SAY_AFTER_MS);
  expect(say).toHaveBeenCalledOnce();
  attached(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(done).not.toHaveBeenCalled();
  held.add(REMOTE);
  arrival.changed();
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toHaveBeenCalledExactlyOnceWith('here');
});

it('a refused one ends at once, and takes its notice away', async () => {
  const arrival = create();
  const opened = arrival.wait(REMOTE);
  await vi.advanceTimersByTimeAsync(SAY_AFTER_MS);
  attached(false);
  expect(await opened).toBe('failed');
  expect(hide).toHaveBeenCalledOnce();
});

it('lets the transport end a remote wait before showing a failure', async () => {
  const arrival = create();
  const done = vi.fn();
  void arrival.wait(REMOTE).then(done);
  await vi.advanceTimersByTimeAsync(ARRIVAL_LIMIT_MS);
  expect(done).not.toHaveBeenCalled();
  expect(hide).not.toHaveBeenCalled();
  attached(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toHaveBeenCalledExactlyOnceWith('failed');
  expect(hide).toHaveBeenCalledOnce();
});

it('gives up on one that never comes', async () => {
  const opened = create().wait('gone');
  await vi.advanceTimersByTimeAsync(ARRIVAL_LIMIT_MS);
  expect(await opened).toBe('failed');
  expect(hide).toHaveBeenCalledOnce();
});

it('two clicks on one agent share the wait', async () => {
  const arrival = create();
  const both = [arrival.wait('s1'), arrival.wait('s1')];
  await vi.advanceTimersByTimeAsync(SAY_AFTER_MS);
  expect(say).toHaveBeenCalledOnce();
  held.add('s1');
  arrival.changed();
  expect(await Promise.all(both)).toEqual(['here', 'here']);
});

it('one asked for later takes the place of the one before, whose answer then counts for nothing', async () => {
  const arrival = create();
  const first = arrival.wait(REMOTE);
  const answerFirst = attached;
  await vi.advanceTimersByTimeAsync(SAY_AFTER_MS);
  const second = arrival.wait('s2');
  expect(await first).toBe('left');
  expect(hide).toHaveBeenCalledOnce();
  const again = arrival.wait(REMOTE);
  expect(await second).toBe('left');
  answerFirst(false);
  await vi.advanceTimersByTimeAsync(0);
  held.add(REMOTE);
  attached(true);
  expect(await again).toBe('here');
});

describe('why an agent did not come', () => {
  const MACHINE = '00000000-0000-4000-8000-000000000001';
  const directory = (machine: object | null, state?: string, online?: boolean) =>
    ({
      machines: machine
        ? [{ id: MACHINE, access: 'view', online: true, remoteAccess: true, ...machine }]
        : [],
      sessions: state ? [{ machine: MACHINE, session: 's9', state, online }] : [],
    }) as unknown as Directory;
  it.each([
    ['its machine still lists it', directory({}, 'idle'), 'online', 'invalid'],
    ['its machine lists it as ended', directory({}, 'ended'), 'online', 'session_ended'],
    ['its machine no longer lists it', directory({}), 'online', 'session_ended'],
    ['its machine is off', directory({ online: false }, 'idle'), 'online', 'machine_offline'],
    [
      'remote access is off there',
      directory({ remoteAccess: false }, 'idle'),
      'online',
      'remote_off',
    ],
    ['the shared session is offline', directory(null, 'idle', false), 'online', 'machine_offline'],
    ['the shared session still exists', directory(null, 'idle', true), 'online', 'invalid'],
    ['its machine is out of reach', directory({ access: 'locked' }), 'online', 'no_access'],
    ['it is no longer shared', directory(null), 'online', 'no_access'],
    ['the connection is down', directory({}, 'idle'), 'offline', 'cloud_unreachable'],
    ['nothing is known yet', null, 'loading', 'cloud_unreachable'],
  ] as const)('%s', (_what, known, status, code) => {
    expect(whyNotHere(REMOTE, known, status)).toBe(code);
  });
  it('one on this computer that never came is gone', () => {
    expect(whyNotHere('s1', null, 'signed-out')).toBe('session_ended');
  });
});
