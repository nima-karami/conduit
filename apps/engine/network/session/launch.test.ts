import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Principal } from '@conduit/protocol/network/access';
import { expect, it, onTestFinished, vi } from 'vitest';
import { RpcFault } from '../../transport/pipe';
import { createLaunchService, type LaunchServicePort, senderOf } from './launch';

const who: Principal = { person: randomUUID(), device: randomUUID(), via: 'client' };
const request = { home: '/home/user', agentId: 'claude' };
const callers = [
  ['a remote start', who],
  ['a start on this computer', 'local'],
] as const;

function setup(over: Partial<LaunchServicePort> = {}, file = ':memory:', machine = 'here') {
  const sessions = new Set<string>();
  const own: Omit<LaunchServicePort, 'db' | 'machine'> = {
    isOwner: () => false,
    authorize: () => true,
    openFolder: async (_who, path) => ({ ok: true, value: path }),
    project: async () => 'local-project',
    async create(_request, { session }) {
      sessions.add(session);
      return { sessionId: session, droppedRoots: [{ path: '/gone', reason: 'not-found' }] };
    },
    run: async () => 'started',
    exists: async (session) => sessions.has(session),
    async remove(session) {
      sessions.delete(session);
    },
    started: () => {},
    ...over,
  };
  const port = {
    machine,
    db: new DatabaseSync(file),
    isOwner: vi.fn(own.isOwner),
    authorize: vi.fn(own.authorize),
    openFolder: vi.fn(own.openFolder),
    project: vi.fn(own.project),
    create: vi.fn(own.create),
    run: vi.fn(own.run),
    exists: vi.fn(own.exists),
    remove: vi.fn(own.remove),
    started: vi.fn(own.started),
  };
  const service = createLaunchService(port);
  onTestFinished(() => service.close());
  return { ...port, service, sessions };
}
function database() {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-launch-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'starts.sqlite');
}
const fault = (kind: string, message: string) => expect.objectContaining({ kind, message });

it.each(callers)(
  '%s asked for again makes one session, also after a restart',
  async (_, caller) => {
    const file = database();
    const id = randomUUID();
    const one = setup({}, file);
    const [a, b] = await Promise.all([
      one.service.launch(caller, id, request),
      one.service.launch(caller, id, request),
    ]);
    expect(b).toEqual(a);
    expect(a).toMatchObject({ sessionId: expect.any(String), droppedRoots: [{ path: '/gone' }] });
    one.service.close();
    const two = setup({ exists: async () => true }, file);
    expect(await two.service.launch(caller, id, request)).toEqual(a);
    await expect(two.service.launch(caller, id, { ...request, home: '/other' })).rejects.toEqual(
      fault('conflict', 'start-changed'),
    );
    expect(one.create).toHaveBeenCalledOnce();
    expect(two.create).not.toHaveBeenCalled();
    expect(one.started).toHaveBeenCalledOnce();
    expect(two.started).not.toHaveBeenCalled();
  },
);
it('another request under an id that is still starting is a conflict', async () => {
  const s = setup();
  const id = randomUUID();
  const first = s.service.launch('local', id, request);
  await expect(
    s.service.launch('local', id, { ...request, firstMessage: 'other' }),
  ).rejects.toEqual(fault('conflict', 'start-changed'));
  await first;
});
it("one person's id never answers with another person's session", async () => {
  const s = setup();
  const id = randomUUID();
  const other: Principal = { ...who, person: randomUUID() };
  const mine = await s.service.launch(who, id, request);
  expect(await s.service.launch(other, id, request)).not.toEqual(mine);
  expect(await s.service.launch('local', id, request)).not.toEqual(mine);
  expect(s.create).toHaveBeenCalledTimes(3);
});
it('the order of the fields and where the window is do not make it another request', async () => {
  const s = setup();
  const id = randomUUID();
  const placement = { focus: true };
  const a = await s.service.launch('local', id, { home: '/a', agentId: 'claude', placement });
  expect(await s.service.launch('local', id, { agentId: 'claude', home: '/a' })).toEqual(a);
});
it('an unknown outcome says checking, and asking again settles it without a second session', async () => {
  const s = setup();
  s.run.mockResolvedValueOnce('unconfirmed');
  const id = randomUUID();
  const first = await s.service.launch(who, id, request);
  expect(first).toMatchObject({ checking: true });
  // It may run, and nobody has to ask again.
  expect(s.started).toHaveBeenCalledOnce();
  const second = await s.service.launch(who, id, request);
  expect(second).toMatchObject({ sessionId: first.sessionId, droppedRoots: [{ path: '/gone' }] });
  expect(second).not.toHaveProperty('checking');
  expect(s.create).toHaveBeenCalledOnce();
});
it('a crash after the session was made is settled by its id, and before it, as failed', async () => {
  for (const made of [true, false]) {
    const file = database();
    const id = randomUUID();
    let reached = () => {};
    const creating = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const crashed = setup(
      {
        create: () => {
          reached();
          return new Promise(() => {});
        },
      },
      file,
    );
    void crashed.service.launch(who, id, request);
    await creating;
    const next = setup({ exists: async () => made }, file);
    const answer = next.service.launch(who, id, request);
    if (made) expect(await answer).toMatchObject({ sessionId: expect.any(String) });
    else await expect(answer).rejects.toEqual(fault('unavailable', 'start-failed'));
    expect(next.create).not.toHaveBeenCalled();
    expect(next.run).toHaveBeenCalledTimes(made ? 1 : 0);
  }
});
it.each(callers)(
  '%s that was refused has started nothing, so it may be asked again',
  async (_, caller) => {
    const s = setup();
    const id = randomUUID();
    s.create.mockRejectedValueOnce(new RpcFault('invalid', 'home-missing'));
    await expect(s.service.launch(caller, id, request)).rejects.toEqual(
      fault('invalid', 'home-missing'),
    );
    const refusal = { reason: 'links-unavailable', message: 'Later' } as const;
    s.create.mockResolvedValueOnce({ refusal });
    expect(await s.service.launch(caller, id, request)).toEqual({ refusal });
    const confirmed = { ...request, confirm: { guests: ['one'], rules: [] } };
    expect(await s.service.launch(caller, id, confirmed)).toMatchObject({
      sessionId: expect.any(String),
    });
  },
);
it('a remote start checks access again after every wait and leaves nothing behind', async () => {
  const s = setup();
  let allowed = true;
  s.authorize.mockImplementation(() => allowed);
  s.openFolder.mockImplementationOnce(async (_who, path) => {
    allowed = false;
    return { ok: true, value: path };
  });
  await expect(s.service.launch(who, randomUUID(), request)).rejects.toEqual(
    fault('refused', 'access-ended'),
  );
  expect(s.create).not.toHaveBeenCalled();
  allowed = true;
  s.run.mockImplementationOnce(async (_session, guard) => {
    allowed = false;
    return guard() ? 'started' : 'refused';
  });
  await expect(s.service.launch(who, randomUUID(), request)).rejects.toEqual(
    fault('refused', 'access-ended'),
  );
  expect(s.sessions.size).toBe(0);
  expect(s.started).not.toHaveBeenCalled();
});
it('an agent that cannot run on a remote start is removed and said to have failed', async () => {
  const s = setup();
  s.run.mockResolvedValueOnce('refused');
  await expect(s.service.launch(who, randomUUID(), request)).rejects.toEqual(
    fault('unavailable', 'start-failed'),
  );
  expect(s.sessions.size).toBe(0);
});
it('a remote start opens only folders its person may use, by their real path', async () => {
  const s = setup();
  s.openFolder.mockImplementation(async (_who, path) =>
    path === '/secret' ? { ok: false, error: 'no_access' } : { ok: true, value: `/real${path}` },
  );
  await s.service.launch(who, randomUUID(), { ...request, roots: ['/b'] });
  expect(s.create.mock.lastCall?.[0]).toMatchObject({
    home: '/real/home/user',
    roots: ['/real/b'],
  });
  await expect(
    s.service.launch(who, randomUUID(), { ...request, roots: ['/secret'] }),
  ).rejects.toEqual(fault('refused', 'invalid-path'));
  expect(s.create).toHaveBeenCalledOnce();
});
it('a start on this computer leaves folders and running it to the app', async () => {
  const s = setup();
  await s.service.launch('local', randomUUID(), { ...request, home: '/missing' });
  expect(s.openFolder).not.toHaveBeenCalled();
  expect(s.run).not.toHaveBeenCalled();
});
it.each(callers)(
  '%s in a space goes to its local project, and an unknown one is an error',
  async (_, caller) => {
    const s = setup();
    const space = randomUUID();
    await s.service.launch(caller, randomUUID(), { ...request, space, projectId: 'ignored' });
    expect(s.project).toHaveBeenCalledWith(caller, space, expect.any(Function));
    const [made] = s.create.mock.lastCall ?? [];
    expect(made).toMatchObject({ projectId: 'local-project' });
    expect(made).not.toHaveProperty('space');
    s.project.mockResolvedValueOnce(null);
    await expect(s.service.launch(caller, randomUUID(), { ...request, space })).rejects.toEqual(
      fault('not_found', 'unknown-space'),
    );
    expect(s.create).toHaveBeenCalledOnce();
  },
);
it("refuses an id that isn't a UUID, someone without access, and everything after closing", async () => {
  const s = setup();
  await expect(s.service.launch('local', 'again', request)).rejects.toEqual(
    fault('invalid', 'invalid-launch'),
  );
  s.authorize.mockReturnValue(false);
  await expect(s.service.launch(who, randomUUID(), request)).rejects.toEqual(
    fault('refused', 'access-ended'),
  );
  s.service.close();
  await expect(s.service.launch('local', randomUUID(), request)).rejects.toEqual(
    fault('server_stopping', expect.any(String)),
  );
  expect(s.create).not.toHaveBeenCalled();
});
it('closing does not wait for a start that hangs, and what it made is found again', async () => {
  const file = database();
  const id = randomUUID();
  const s = setup({}, file);
  let answer = (_state: 'started') => {};
  s.run.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const start = s.service.launch(who, id, request);
  await vi.waitFor(() => expect(s.run).toHaveBeenCalled());
  s.service.close();
  answer('started');
  await expect(start).rejects.toEqual(fault('server_stopping', expect.any(String)));
  const next = setup({ exists: async (session) => s.sessions.has(session) }, file);
  const [session] = s.sessions;
  expect(await next.service.launch(who, id, request)).toMatchObject({ sessionId: session });
  expect(next.create).not.toHaveBeenCalled();
});
it('access to the space is asked about with access to the machine', async () => {
  const s = setup();
  const space = randomUUID();
  s.authorize.mockImplementation((_who, on) => on !== space);
  await expect(s.service.launch(who, randomUUID(), { ...request, space })).rejects.toEqual(
    fault('refused', 'access-ended'),
  );
  expect(await s.service.launch(who, randomUUID(), request)).toHaveProperty('sessionId');
});
it("many starts of one person don't use up this computer's own", async () => {
  const s = setup({ openFolder: () => new Promise(() => {}) });
  for (let i = 0; i < 64; i++) void s.service.launch(who, randomUUID(), request);
  await expect(s.service.launch(who, randomUUID(), request)).rejects.toEqual(
    fault('refused', 'Too many starts at once'),
  );
  expect(await s.service.launch('local', randomUUID(), request)).toHaveProperty('sessionId');
});
it('an error after the session was made keeps its id, so asking again makes no second one', async () => {
  const s = setup();
  const id = randomUUID();
  s.create.mockImplementationOnce(async (_request, { session }) => {
    s.sessions.add(session);
    throw Error('The message store failed');
  });
  await expect(s.service.launch(who, id, request)).rejects.toThrow('The message store failed');
  const [session] = s.sessions;
  expect(await s.service.launch(who, id, request)).toMatchObject({ sessionId: session });
  expect(s.create).toHaveBeenCalledOnce();
});
it('one person gets the same session from every device, and each agent its own', async () => {
  const file = database();
  const s = setup({}, file);
  const id = randomUUID();
  const phone: Principal = { ...who, device: randomUUID() };
  const agent = (session: string, device = who.device): Principal => ({
    ...who,
    device,
    via: 'agent',
    session,
  });
  const [mine, again] = await Promise.all([
    s.service.launch(who, id, request),
    s.service.launch(phone, id, request),
  ]);
  expect(again).toEqual(mine);
  expect(s.create).toHaveBeenCalledOnce();
  const agents = [agent('claude-1'), agent('claude-2'), agent('claude-1', phone.device)];
  const others = await Promise.all(agents.map((caller) => s.service.launch(caller, id, request)));
  expect(new Set([mine, ...others].map((answer) => answer.sessionId)).size).toBe(4);
  s.service.close();
  // Signed in again, the same computer is another device.
  const next = setup({ exists: async () => true }, file);
  expect(await next.service.launch({ ...who, device: randomUUID() }, id, request)).toEqual(mine);
  expect(next.create).not.toHaveBeenCalled();
});
it('another device of the person needs access itself', async () => {
  const phone: Principal = { ...who, device: randomUUID() };
  const s = setup({ authorize: (caller) => caller.device !== phone.device });
  const id = randomUUID();
  await s.service.launch(who, id, request);
  await expect(s.service.launch(phone, id, request)).rejects.toEqual(
    fault('refused', 'access-ended'),
  );
});
it.each(callers)(
  '%s whose session is gone says it has ended and never starts a second agent, also after a restart',
  async (_, caller) => {
    const file = database();
    const id = randomUUID();
    const s = setup({}, file);
    await s.service.launch(caller, id, request);
    s.sessions.clear();
    const ended = fault('not_found', 'session-ended');
    for (let i = 0; i < 2; i++)
      await expect(s.service.launch(caller, id, request)).rejects.toEqual(ended);
    s.service.close();
    const next = setup({}, file);
    for (let i = 0; i < 2; i++)
      await expect(next.service.launch(caller, id, request)).rejects.toEqual(ended);
    for (const { create, run } of [s, next]) {
      expect(create).toHaveBeenCalledTimes(create === s.create ? 1 : 0);
      expect(run).toHaveBeenCalledTimes(run === s.run && caller !== 'local' ? 1 : 0);
    }
  },
);
it('says who started it before the start counts as finished, so a crash between loses nothing', async () => {
  const file = database();
  const id = randomUUID();
  const s = setup({}, file);
  // The engine stops right here.
  s.started.mockImplementationOnce(() => s.service.close());
  await expect(s.service.launch(who, id, request)).rejects.toEqual(
    fault('server_stopping', expect.any(String)),
  );
  const next = setup({ exists: async () => true }, file);
  await next.service.launch(who, id, request);
  expect(next.started).toHaveBeenCalledOnce();
});
it('waits only briefly for a locked file, because the whole engine waits with it', async () => {
  const file = database();
  const s = setup({}, file);
  const other = new DatabaseSync(file);
  onTestFinished(() => other.close());
  other.exec('BEGIN IMMEDIATE');
  const began = performance.now();
  await expect(s.service.launch('local', randomUUID(), request)).rejects.toThrow('locked');
  expect(performance.now() - began).toBeLessThan(2000);
});
it("only the owner's own client speaks for the owner", () => {
  const isOwner = (person: string) => person === who.person;
  const agent: Principal = { ...who, via: 'agent', session: 'claude-1' };
  const guest: Principal = { ...who, person: randomUUID() };
  expect(senderOf('local', isOwner)).toBeUndefined();
  expect(senderOf(who, isOwner)).toBeUndefined();
  // Told as the owner's own words, an agent's message would carry the owner's authority.
  expect(senderOf(agent, isOwner)).toBe(agent);
  expect(senderOf(guest, isOwner)).toBe(guest);
});
it('makes the same session for an id whose record was lost, so there is never a second one', async () => {
  const id = randomUUID();
  const phone: Principal = { ...who, device: randomUUID() };
  const agent: Principal = { ...who, via: 'agent', session: 'claude-1' };
  const made = async (caller: Principal | 'local', request_: string, here = 'here') =>
    (await setup({}, ':memory:', here).service.launch(caller, request_, request)).sessionId;
  const first = await made(who, id);
  expect(await made(phone, id)).toBe(first);
  const others = await Promise.all([
    made(who, randomUUID()),
    made('local', id),
    made(agent, id),
    made({ ...who, person: randomUUID() }, id),
    made(who, id, 'another machine'),
  ]);
  expect(new Set([first, ...others]).size).toBe(6);
  const sessions = new Set([first]);
  const create = async () => {
    throw new RpcFault('conflict', 'Session ID already in use');
  };
  const s = setup({ create, exists: async (session) => sessions.has(session) });
  await expect(s.service.launch(who, id, request)).rejects.toThrow('already in use');
  // It is known now, so asking again finds the one that runs.
  expect(await s.service.launch(who, id, request)).toEqual({ sessionId: first });
});
it("one id is one start for the owner, here and on another device, but not for the owner's agent", async () => {
  const { service, create } = setup({ isOwner: (person) => person === who.person });
  const id = randomUUID();
  const here = await service.launch('local', id, request);
  expect(await service.launch(who, id, request)).toEqual(here);
  expect(create).toHaveBeenCalledOnce();
  const agent: Principal = { ...who, via: 'agent', session: 'claude-1' };
  const guest: Principal = { ...who, person: randomUUID() };
  const others = [
    await service.launch(agent, id, request),
    await service.launch(guest, id, request),
  ];
  expect(new Set([here, ...others].map((s) => s.sessionId)).size).toBe(3);
});
