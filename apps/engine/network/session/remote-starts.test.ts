import { randomUUID } from 'node:crypto';
import type { Principal } from '@conduit/protocol/network/access';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RpcFault } from '../../transport/pipe';
import type { Frame } from './dispatch';
import { withStarts } from './remote-starts';

type Deps = Parameters<typeof withStarts>[1];
const owner: Principal = { person: randomUUID(), device: randomUUID(), via: 'client' };
const guest: Principal = { ...owner, person: randomUUID() };
const press = { type: 'openRepo', requestId: 7, path: '/work', agentId: 'claude' };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(who = owner) {
  const launch = vi.fn<Deps['launch']>(async () => ({ sessionId: 'new' }));
  const stop = vi.fn<Deps['stop']>(async () => {});
  const inner = { handle: vi.fn(async () => {}), restrict: vi.fn(), dispose: vi.fn() };
  const handler = withStarts(
    { resolve: () => [], open: () => inner },
    { launch, stop, isOwner: (person) => person === owner.person },
  );
  const sent: unknown[] = [];
  const channel = {
    send: async (text: string) => void sent.push(JSON.parse(text).message),
  } as Parameters<typeof handler.open>[0];
  const client = handler.open(channel, who, 'filtered');
  const held: Promise<unknown>[] = [];
  const handle = (body: Extract<Frame, { kind: 'workbench' }>['body']) =>
    client.handle({ kind: 'workbench', body }, who, 'filtered', (work) => void held.push(work));
  async function post(message: object) {
    await handle({ post: message });
    await held.at(-1);
    return sent.at(-1);
  }
  return { launch, stop, inner, sent, held, handle, post };
}
const result = (more: object) => ({
  type: 'openRepo:result',
  requestId: 7,
  droppedRoots: [],
  ...more,
});

it('starts with only what a client on another device may ask for', async () => {
  const s = setup();
  const launchId = randomUUID();
  const more = { projectId: 'mine', command: { command: 'sh', args: [] }, openedBy: 'x' };
  expect(await s.post({ ...press, ...more, launchId, roots: ['/b'] })).toEqual(
    result({ sessionId: 'new' }),
  );
  expect(s.launch).toHaveBeenCalledExactlyOnceWith(owner, launchId, {
    home: '/work',
    agentId: 'claude',
    roots: ['/b'],
  });
  expect(s.inner.handle).not.toHaveBeenCalled();
});
it('a start without an id is refused', async () => {
  const s = setup();
  for (const launchId of [undefined, 'again'])
    expect(await s.post({ ...press, launchId })).toEqual(result({ error: 'server-unavailable' }));
  expect(s.launch).not.toHaveBeenCalled();
});
it('says it is checking when the start is slow, and the work goes on', async () => {
  const s = setup();
  s.launch.mockReturnValueOnce(new Promise(() => {}));
  const answer = s.post({ ...press, launchId: randomUUID() });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await answer).toEqual(result({ checking: true }));
  s.launch.mockResolvedValueOnce({ sessionId: 'new', checking: true });
  expect(await s.post({ ...press, launchId: randomUUID() })).toEqual(
    result({ sessionId: 'new', checking: true }),
  );
});
it('only the owner may confirm a change of rules, or have a file read for the agent', async () => {
  const confirm = { guests: ['one'], rules: ['rule'] };
  const brief = { kind: 'file', path: '/notes.md' };
  const mine = setup();
  await mine.post({ ...press, launchId: randomUUID(), confirm, brief });
  expect(mine.launch.mock.lastCall?.[2]).toMatchObject({ confirm, brief });
  const theirs = setup(guest);
  await theirs.post({ ...press, launchId: randomUUID(), confirm });
  expect(theirs.launch.mock.lastCall?.[2]).toMatchObject({
    confirm: { guests: ['one'], rules: [] },
  });
  expect(await theirs.post({ ...press, launchId: randomUUID(), brief })).toEqual(
    result({ error: 'brief-unreadable' }),
  );
  expect(theirs.launch).toHaveBeenCalledOnce();
});
it('starts an agent for an older client that still sends a card link, and drops the link', async () => {
  const s = setup(owner);
  await s.post({ ...press, launchId: randomUUID(), cardId: 'card-1' });
  expect(s.launch.mock.lastCall?.[2]).toEqual({ home: '/work', agentId: 'claude' });
});
it('answers with a reason the client knows, and never with what the fault says', async () => {
  const s = setup(guest);
  const faults = [
    [new RpcFault('not_found', 'unknown-space'), 'unknown-space'],
    [new RpcFault('needs_confirmation', 'Confirm the change'), 'unknown-space'],
    [new RpcFault('not_found', 'session-ended'), 'session-ended'],
    [new RpcFault('conflict', 'start-changed'), 'start-changed'],
    [new RpcFault('refused', 'access-ended'), 'access-ended'],
    [new RpcFault('unavailable', 'start-failed'), 'start-failed'],
    [new RpcFault('refused', '/home/owner/secret'), 'server-unavailable'],
    [new Error('/home/owner/secret'), 'server-unavailable'],
  ] as const;
  for (const [fault, error] of faults) {
    s.launch.mockRejectedValueOnce(fault);
    expect(await s.post({ ...press, launchId: randomUUID() })).toEqual(result({ error }));
  }
});
it('stops an agent, says so when it cannot, and leaves everything else to the workbench', async () => {
  const s = setup();
  await s.post({ type: 'kill', id: 'abc' });
  expect(s.stop).toHaveBeenCalledExactlyOnceWith('abc', owner);
  expect(s.sent).toEqual([]);
  s.stop.mockRejectedValueOnce(Error('/home/owner/secret'));
  expect(await s.post({ type: 'kill', id: 'abc' })).toEqual({
    type: 'error',
    message: "The agent couldn't be stopped.",
  });
  const asked = { type: 'kill', id: 'abc', requestId: 4 };
  expect(await s.post(asked)).toEqual({ type: 'session:opResult', requestId: 4, ok: true });
  s.stop.mockRejectedValueOnce(Error('/home/owner/secret'));
  expect(await s.post(asked)).toEqual({
    type: 'session:opResult',
    requestId: 4,
    ok: false,
    message: "The agent couldn't be stopped.",
  });
  await s.handle({ post: { type: 'readFile', path: '/a' } });
  await s.handle({ id: randomUUID(), call: 'kill', args: ['abc'] });
  expect(s.inner.handle).toHaveBeenCalledTimes(2);
  expect(s.stop).toHaveBeenCalledTimes(4);
});
