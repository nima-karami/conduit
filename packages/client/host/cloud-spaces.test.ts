import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFakeNetwork,
  demoDirectory,
  MACHINES,
  PEOPLE,
  SPACES,
} from '../dashboard/network.fake';
import { createCloudSpaces } from './cloud-spaces';

const call = vi.fn();
const emit = vi.fn();
const listChanged = vi.fn();
let network: ReturnType<typeof createFakeNetwork>;
let spaces: ReturnType<typeof createCloudSpaces>;
beforeEach(() => {
  vi.clearAllMocks();
  call.mockResolvedValue({ ok: true, value: { id: 'new' } });
  network = createFakeNetwork({ cloud: call });
  spaces = createCloudSpaces(network.store, emit, listChanged);
});

const DEPLOY = qualify(MACHINES.workstation, 'deploy');
const state = (...ids: string[]) =>
  ({
    type: 'state',
    sessions: ids.map((id) => ({ id, projectId: 'the machine’s own' })),
  }) as unknown as Extract<HostToWebview, { type: 'state' }>;
const inSpaces = (message: { sessions: { projectId?: string }[] }) =>
  message.sessions.map(({ projectId }) => projectId);
const inSpace = (space: string | null) => ({
  ...demoDirectory,
  sessions: demoDirectory.sessions.map((entry) =>
    entry.session === 'deploy' ? { ...entry, space } : entry,
  ),
});
const away = () => ({
  ...demoDirectory,
  machines: demoDirectory.machines.map((entry) =>
    entry.id === MACHINES.workstation ? { ...entry, online: false } : entry,
  ),
});
const said = () => vi.waitFor(() => expect(emit).toHaveBeenCalled());

it('lists the Cloud’s spaces and puts each agent in its own', () => {
  expect(spaces.projects()).toEqual([
    { id: SPACES.shop, name: 'shop', order: 0, space: SPACES.shop, shared: true },
    { id: SPACES.infra, name: 'infra', order: 1, space: SPACES.infra },
  ]);
  const unknown = qualify(MACHINES.workstation, 'unknown');
  expect(inSpaces(spaces.place(state(DEPLOY, unknown), MACHINES.workstation))).toEqual([
    SPACES.infra,
    undefined,
  ]);
});

it('tells the app when an agent or a space changes, and only then', () => {
  spaces.place(state(DEPLOY), MACHINES.workstation);
  network.set({ ...demoDirectory, revision: demoDirectory.revision + 1 });
  expect(listChanged).not.toHaveBeenCalled();
  network.set(inSpace(SPACES.shop));
  expect(listChanged).toHaveBeenCalledOnce();
  expect(emit).toHaveBeenCalledExactlyOnceWith(expect.anything(), MACHINES.workstation);
  expect(inSpaces(emit.mock.calls[0][0])).toEqual([SPACES.shop]);
});

it('makes a space in the person’s own network', async () => {
  expect(spaces.handle({ type: 'project:create', name: 'Docs', requestId: 1 })).toBeNull();
  await said();
  expect(call).toHaveBeenCalledExactlyOnceWith('POST spaces', {
    body: { id: expect.any(String), name: 'Docs', network: demoDirectory.networks[0].id },
  });
  expect(emit).toHaveBeenCalledWith({ type: 'project:created', requestId: 1, id: 'new' });
});

it('renames and deletes a space, and says when the Cloud refuses', async () => {
  const params = { id: SPACES.shop };
  spaces.handle({ type: 'project:rename', id: SPACES.shop, name: 'Store' });
  spaces.handle({ type: 'project:delete', id: SPACES.shop, requestId: 2 });
  await said();
  expect(call.mock.calls).toEqual([
    ['PATCH spaces/:id', { params, body: { name: 'Store' } }],
    ['DELETE spaces/:id', { params }],
  ]);
  expect(emit.mock.calls).toEqual([[{ type: 'session:opResult', requestId: 2, ok: true }]]);

  emit.mockClear();
  call.mockResolvedValue({ ok: false, error: 'no_access' });
  spaces.handle({ type: 'project:create', name: 'Docs', requestId: 3 });
  spaces.handle({ type: 'project:rename', id: SPACES.shop, name: 'Store' });
  spaces.handle({ type: 'project:delete', id: SPACES.shop, requestId: 4 });
  await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(3));
  expect(emit.mock.calls.map(([message]) => message)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'project:opResult', requestId: 3, ok: false }),
      expect.objectContaining({ type: 'error' }),
      expect.objectContaining({ type: 'session:opResult', requestId: 4, ok: false }),
    ]),
  );
});

it('a move the machine can’t be asked about shows an agent to nobody new without asking', async () => {
  network.set(away());
  const move = { type: 'session:setProject', sessionId: DEPLOY, projectId: SPACES.shop } as const;
  spaces.handle({ ...move, confirmedGains: [], requestId: 5 });
  await said();
  expect(call).not.toHaveBeenCalled();
  expect(emit).toHaveBeenCalledWith({
    type: 'session:opResult',
    requestId: 5,
    ok: false,
    reason: 'needs_confirmation',
    gains: [{ linkId: PEOPLE.sam, name: 'Sam' }],
    rules: [],
  });

  emit.mockClear();
  spaces.handle({ ...move, confirmedGains: [PEOPLE.sam], requestId: 6 });
  await said();
  expect(call).toHaveBeenCalledExactlyOnceWith('PUT spaces/:id/sessions', {
    params: { id: SPACES.shop },
    body: {
      machine: MACHINES.workstation,
      session: 'deploy',
      in: true,
      people: expect.arrayContaining([PEOPLE.sam]),
    },
  });
  expect(emit).toHaveBeenCalledWith({ type: 'session:opResult', requestId: 6, ok: true });
});

it('takes an agent out of its space', async () => {
  network.set(away());
  const out = { sessionId: DEPLOY, projectId: null, confirmedGains: [], requestId: 7 };
  spaces.handle({ type: 'session:setProject', ...out });
  await said();
  expect(call).toHaveBeenCalledExactlyOnceWith('PUT spaces/:id/sessions', {
    params: { id: SPACES.infra },
    body: { machine: MACHINES.workstation, session: 'deploy', in: false },
  });
});

it('a move goes to the agent’s own machine while that is online, which knows the rules too', () => {
  const move = {
    type: 'session:setProject' as const,
    sessionId: DEPLOY,
    confirmedGains: [PEOPLE.sam],
    confirmedRules: ['r1'],
    requestId: 8,
  };
  const there = { ...move, projectId: null, space: SPACES.shop };
  expect(spaces.handle({ ...move, projectId: SPACES.shop })).toEqual(there);
  expect(spaces.handle(there)).toEqual(there);
  expect(spaces.handle({ ...move, projectId: null })).toEqual({ ...move, projectId: null });
  expect(call).not.toHaveBeenCalled();
});

it('an agent that isn’t shared yet is in its space all the same', () => {
  network.set(inSpace(null));
  const held = state(DEPLOY);
  held.sessions[0] = {
    ...held.sessions[0],
    waitsIn: { space: SPACES.shop, name: 'shop', reached: true },
  } as never;
  expect(inSpaces(spaces.place(held, MACHINES.workstation))).toEqual([SPACES.shop]);
});

it('leaves everything else to the machines', () => {
  const kill = { type: 'kill', id: DEPLOY } as const;
  expect(spaces.handle(kill)).toBe(kill);
});

it('a retry after a lost answer uses the same space id until creation succeeds', async () => {
  call.mockResolvedValueOnce({ ok: false, error: 'timeout' });
  for (const requestId of [1, 2, 3]) {
    emit.mockClear();
    spaces.handle({ type: 'project:create', name: 'Docs', requestId });
    await said();
  }
  const ids = call.mock.calls.map(([, request]) => request.body.id);
  expect(ids[0]).toEqual(expect.any(String));
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[1]);
});

describe('in Desktop, beside this computer’s own projects', () => {
  const host = vi.fn();
  const HELD = { id: 'p-shop', name: 'shop', order: 0, space: SPACES.shop };
  const PLAIN = { id: 'p-notes', name: 'notes', order: 1 };
  const SEEN = { ...HELD, shared: true };
  const local = () =>
    ({ type: 'state', sessions: [], projects: [HELD, PLAIN] }) as unknown as Extract<
      HostToWebview,
      { type: 'state' }
    >;
  let desktop: ReturnType<typeof createCloudSpaces>;
  beforeEach(() => {
    desktop = createCloudSpaces(network.store, emit, listChanged, host);
    desktop.local(local());
  });
  const move = (sessionId: string, projectId: string | null) =>
    ({
      type: 'session:setProject',
      sessionId,
      projectId,
      confirmedGains: [PEOPLE.sam] as string[],
      requestId: 4,
    }) as const;
  const remoteIn = (space: string) => {
    network.set(inSpace(space));
    return inSpaces(desktop.place(state(DEPLOY), MACHINES.workstation));
  };

  it('puts another computer’s agent in the project that is its space, else in the Cloud’s own', () => {
    expect(remoteIn(SPACES.shop)).toEqual(['p-shop']);
    expect(remoteIn(SPACES.infra)).toEqual([SPACES.infra]);
  });

  it('lists the Cloud’s other spaces after this computer’s projects', () => {
    expect(desktop.local(local()).projects).toEqual([
      SEEN,
      PLAIN,
      { id: SPACES.infra, name: 'infra', order: 2, space: SPACES.infra },
    ]);
  });

  it('shows a space made here once while the engine has not paired it yet', () => {
    const made = { id: 'p-infra', name: 'infra', order: 2 };
    const list = { ...local(), projects: [HELD, PLAIN, made] };
    expect(desktop.local(list).projects).toEqual([SEEN, PLAIN, made]);
    expect(remoteIn(SPACES.infra)).toEqual(['p-infra']);
    const paired = { ...made, space: SPACES.infra };
    expect(desktop.local({ ...list, projects: [HELD, PLAIN, paired] }).projects).toEqual([
      SEEN,
      PLAIN,
      paired,
    ]);
  });

  it('does not take an older project for the Cloud’s space of the same name', () => {
    const old = { id: 'p-old', name: 'infra', order: 0 };
    const again = createCloudSpaces(network.store, emit, listChanged, host);
    expect(again.local({ ...local(), projects: [old] }).projects?.map(({ id }) => id)).toEqual([
      'p-old',
      SPACES.shop,
      SPACES.infra,
    ]);
  });

  it('sends the list again when a space of the Cloud changes', () => {
    emit.mockClear();
    network.set({ ...demoDirectory, spaces: [] });
    expect(emit.mock.calls.find(([message]) => message.type === 'state')?.[0]).toMatchObject({
      projects: [HELD, PLAIN],
    });
  });

  it('renames the Cloud’s space first and this computer’s project only then', async () => {
    const rename = { type: 'project:rename', id: HELD.id, name: 'Store' } as const;
    expect(desktop.handle(rename)).toBeNull();
    await vi.waitFor(() => expect(host).toHaveBeenCalledExactlyOnceWith(rename));
    expect(call).toHaveBeenCalledExactlyOnceWith('PATCH spaces/:id', {
      params: { id: SPACES.shop },
      body: { name: 'Store' },
    });

    host.mockClear();
    call.mockResolvedValue({ ok: false, error: 'cloud_unreachable' });
    desktop.handle(rename);
    await said();
    expect(emit).toHaveBeenCalledWith({
      type: 'error',
      message: 'The Cloud didn’t make this change.',
    });
    expect(host).not.toHaveBeenCalled();
  });

  it('asks the Cloud first, and keeps the project and the space when it says no', async () => {
    const gone = { type: 'project:delete', id: HELD.id, requestId: 2 } as const;
    call.mockResolvedValueOnce({ ok: false, error: 'cloud_unreachable' });
    expect(desktop.handle(gone)).toBeNull();
    await said();
    expect(host).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith({
      type: 'session:opResult',
      requestId: 2,
      ok: false,
      message: 'The Cloud didn’t make this change.',
    });

    call.mockResolvedValueOnce({ ok: true, value: {} });
    desktop.handle(gone);
    expect(host).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(host).toHaveBeenCalledExactlyOnceWith(gone));
    expect(call).toHaveBeenLastCalledWith('DELETE spaces/:id', { params: { id: SPACES.shop } });
  });

  it('marks the spaces of mine that other people have, which they would lose', () => {
    const shared = desktop.local(local()).projects?.find(({ id }) => id === HELD.id);
    expect(shared).toEqual(SEEN);
    network.set({
      ...demoDirectory,
      spaces: demoDirectory.spaces.map((space) => ({ ...space, people: [space.owner] })),
    });
    expect(desktop.local(local()).projects?.find(({ id }) => id === HELD.id)).toEqual(HELD);
  });

  it('removes only the project here for another person’s space, which isn’t mine to delete', () => {
    network.set({
      ...demoDirectory,
      spaces: demoDirectory.spaces.map((space) => ({ ...space, owner: PEOPLE.sam })),
    });
    const gone = { type: 'project:delete', id: HELD.id, requestId: 2 } as const;
    expect(desktop.handle(gone)).toBe(gone);
    expect(call).not.toHaveBeenCalled();
  });

  it('leaves what is only this computer’s to it', () => {
    const own = [
      { type: 'project:rename', id: PLAIN.id, name: 'n' },
      { type: 'project:delete', id: PLAIN.id, requestId: 1 },
      { type: 'project:create', name: 'New', requestId: 1 },
      { type: 'project:deletePreview', id: HELD.id, requestId: 1 },
      move('s1', PLAIN.id),
      move('s1', HELD.id),
      move('s1', null),
    ] as const;
    for (const message of own) expect(desktop.handle(message)).toBe(message);
    expect(call).not.toHaveBeenCalled();
  });

  it('asks this computer’s engine for its copy of a space of the Cloud', () => {
    expect(desktop.handle(move('s1', SPACES.infra))).toEqual({
      ...move('s1', null),
      space: SPACES.infra,
    });
  });

  it('moves another computer’s agent by the Cloud’s id of the chosen project', () => {
    expect(desktop.handle(move(DEPLOY, HELD.id))).toEqual({
      ...move(DEPLOY, null),
      space: SPACES.shop,
    });
  });

  it('refuses to move another computer’s agent into a project the Cloud doesn’t know', () => {
    expect(desktop.handle(move(DEPLOY, PLAIN.id))).toBeNull();
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session:opResult', requestId: 4, ok: false }),
    );
  });
});
