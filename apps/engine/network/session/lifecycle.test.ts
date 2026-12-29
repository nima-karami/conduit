import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import { agentCall, agentToolArgs } from '@conduit/protocol/network/tasks';
import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import { expect, it, vi } from 'vitest';
import { createSizeArbiter } from '../../runtime/size-owner';
import { createNetworkIdentity } from '../identity/module';
import { createSessionLifecycle, namedForAgent } from './lifecycle';
import { createMachineSettings } from './machine-settings';

it('joins with real keys, advertises a session, hides it on remote-off and stops on leave', async ({
  onTestFinished,
}) => {
  const cloud = await createTestCloud();
  const dir = mkdtempSync(join(tmpdir(), 'conduit-relay-'));
  const owner = cloud.person('Owner');
  const client = await cloud.device(owner.id, 'client');
  const { origin } = cloud;
  const identity = createNetworkIdentity({
    leaving: async () => {},
    dir: join(dir, 'device'),
    origin,
    form: 'lite',
    version: '1',
    system: 'linux',
    name: 'Tower',
  });
  const settings = createMachineSettings({
    file: join(dir, 'settings.json'),
    name: 'Tower',
    owner: () => owner.id,
    startsWithComputer: null,
    changed: () => life.settingsChanged(),
  });
  const sizeOwner = createSizeArbiter({
    announce: vi.fn(),
    apply: vi.fn(),
    currentSize: vi.fn(),
    now: Date.now,
    after: vi.fn(),
  });
  const spacesChanged = vi.fn();
  const warn = vi.fn();
  const peopleUnsaved = vi.fn();
  const life = createSessionLifecycle({
    dir,
    log: { debug() {}, info() {}, warn() {} },
    identity,
    settings,
    form: 'lite',
    version: '1',
    sizeOwner,
    ended: async () => null,
    running: () => null,
    onOutput: () => () => {},
    observe: vi.fn(),
    input: vi.fn(),
    here: vi.fn(),
    agents: () => [],
    remoteAsks: () => 0,
    agentWork: { start: vi.fn(), exists: vi.fn(), deliver: vi.fn(), run: vi.fn() },
    tasksChanged: vi.fn(),
    projects: () => ({
      list: [{ id: 'local-shop', name: 'Shop', theirs: false, cloud: null }],
      complete: true,
    }),
    createProject: () => null,
    spacesChanged,
    claimProject: () => {},
    renameProject: () => {},
    removeProject: () => {},
    moveSession: () => {},
    ownersOnly: () => false,
    startedSessions: () => [],
    departures: () => {},
    stopDeparted: async () => {},
    dropped: vi.fn(),
    sessions: () => [
      {
        id: 'raw',
        name: 'Session',
        harness: 'other',
        state: 'idle',
        project: null,
        openedBy: null,
        lastActivity: 1,
      },
    ],
    warn,
    peopleUnsaved,
    notCleared: vi.fn(),
    notOpened: vi.fn(),
    reportRefused: vi.fn(),
  });
  onTestFinished(async () => {
    await life.close();
    await identity.close();
    await cloud.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const admission = await requestAdmission(
    createCloudCaller({ origin, token: async () => null }),
    origin,
    client.keys,
  );
  if (!admission.ok) throw Error(admission.error);
  const api = createCloudCaller({ origin, token: async () => admission.value.token });
  // Before the join: the first read can be over by the time the directory answers.
  const followed = vi.fn();
  life.network.onEvent(followed);
  expect(identity.member()).toBeNull();
  const result = await identity.join(origin);
  if (!result.ok) throw Error(result.error);
  expect(
    (await api.call('POST join/:code/connect', { params: { code: result.value.code }, body: {} }))
      .ok,
  ).toBe(true);
  const sessions = async () => {
    const answer = await api.call('GET directory');
    if (!answer.ok) throw Error(answer.error);
    return answer.value.sessions;
  };
  await vi.waitFor(async () => expect(await sessions()).toMatchObject([{ session: 'raw' }]), {
    timeout: 15000,
    interval: 250,
  });
  expect(life.active()).toBe(true);
  expect(identity.member()).toBe(life.machine());
  expect(life.network.self()).toEqual({ device: life.machine(), person: owner.id });
  await vi.waitFor(
    () => expect(life.network.networks()).toMatchObject([{ owner: owner.id }]),
    5000,
  );
  const space = await vi.waitFor(() => {
    const known = life.spaceOf('local-shop');
    if (!known) throw Error('Not adopted yet');
    return known;
  }, 5000);
  cloud.fail('GET directory', 'cloud_unreachable');
  // Only this computer's own app may go by what the engine last knew.
  expect(await life.projectOf('local', space, () => true)).toBe('local-shop');
  await expect(
    life.projectOf({ via: 'client', person: owner.id, device: client.id }, space, () => true),
  ).rejects.toMatchObject({ kind: 'unavailable' });
  expect(life.reached()).toBe(false);
  spacesChanged.mockClear();
  cloud.fail('GET directory', null);
  expect(await life.projectOf('local', space, () => true)).toBe('local-shop');
  expect(life.reached()).toBe(true);
  expect(spacesChanged).toHaveBeenCalled();
  const guest = cloud.person('Guest');
  cloud.addMember(owner.network, guest.id);
  const machine = life.machine() ?? '';
  const shop = { network: owner.network, name: 'Shop', owner: owner.id };
  const [seen, hidden] = [randomUUID(), randomUUID()];
  cloud.setSpaces([
    { ...shop, id: seen, people: [guest.id], sessions: [{ machine, session: 'raw' }] },
    { ...shop, id: hidden, name: 'Other', people: [], sessions: [{ machine, session: 'raw' }] },
  ]);
  cloud.setGrants([
    {
      by: owner.id,
      network: owner.network,
      to: guest.id,
      agentsToo: false,
      level: 'control-start',
      on: { kind: 'machine', id: machine },
    },
  ]);
  const { id: device } = await cloud.device(guest.id, 'client');
  const who = { via: 'client', person: guest.id, device } as const;
  await vi.waitFor(() => expect(life.mayStart(who, seen)).toBe(true), {
    timeout: 20000,
    interval: 100,
  });
  expect(life.mayStart(who)).toBe(true);
  // Its networks are read again once it is online, and from then on it hears what moves.
  await vi.waitFor(() => expect(followed).toHaveBeenCalledWith(null), 10000);
  cloud.addMember(owner.network, cloud.person('Another').id);
  await vi.waitFor(
    () => expect(followed).toHaveBeenCalledWith(expect.objectContaining({ t: 'access' })),
    5000,
  );
  expect(life.mayStart(who, hidden)).toBe(false);
  // Who is in a space can't be saved, as on a full disk: the news still arrives, and it is saved later.
  const stores = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  using disk = new DatabaseSync(
    join(dir, stores.find((file) => file.endsWith('activity.sqlite')) ?? 'missing'),
  );
  disk.exec(
    "CREATE TRIGGER full BEFORE INSERT ON engine_space_people BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  peopleUnsaved.mockClear();
  followed.mockClear();
  const late = randomUUID();
  const spaces = [{ ...shop, id: late, name: 'Late', people: [guest.id], sessions: [] }];
  cloud.setSpaces(spaces);
  // Whoever joins after the space is in no list without it, so the engine has met the full disk by then.
  const newcomer = cloud.person('Newcomer');
  cloud.addMember(owner.network, newcomer.id);
  await vi.waitFor(() => expect(life.personName(newcomer.id)).toBe('Newcomer'), 5000);
  expect(peopleUnsaved).toHaveBeenCalledOnce();
  await vi.waitFor(
    () => expect(followed).toHaveBeenCalledWith(expect.objectContaining({ t: 'directory' })),
    5000,
  );
  disk.exec('DROP TRIGGER full');
  cloud.setSpaces(spaces);
  const saved = disk.prepare('SELECT space FROM engine_space_people');
  await vi.waitFor(() => expect(saved.all()).toContainEqual({ space: late }), 5000);
  await settings.handle('machine.change', { set: 'remoteAccess', to: false });
  expect(life.active()).toBe(false);
  await vi.waitFor(async () => expect(await sessions()).toEqual([]), {
    timeout: 8000,
    interval: 250,
  });
  followed.mockClear();
  await identity.leave();
  expect(identity.member()).toBeNull();
  expect(life.machine()).toBeNull();
  expect(followed).toHaveBeenCalledWith(null);
  expect([life.network.self(), life.network.networks(), life.cloud()]).toEqual([null, null, null]);
}, 50000);

it('takes only the owner’s named confirmations for current members of the opener’s space', () => {
  const [owner, bob, carol, machine, space] = Array.from({ length: 5 }, () => randomUUID());
  const opener = { via: 'agent', person: owner, device: machine, session: 'inside' } as const;
  const current = {
    sessions: [
      {
        machine,
        session: 'inside',
        space,
        title: 'Parent',
        harness: 'other',
        state: 'idle',
        openedBy: null,
        controller: null,
        access: 'owner',
        lastActivity: 1,
      },
    ],
    spaces: [{ id: space, network: owner, name: 'Shop', owner, people: [bob] }],
  } satisfies Parameters<typeof namedForAgent>[0];
  expect(namedForAgent(current, owner, opener, space, [bob, carol])).toEqual([bob]);
  expect(namedForAgent(current, owner, { ...opener, person: carol }, space, [bob])).toEqual([]);
  expect(namedForAgent(current, owner, { ...opener, session: 'outside' }, space, [bob])).toEqual(
    [],
  );
  expect(namedForAgent(current, owner, opener, space, [carol])).toEqual([]);
});

it('accepts named confirmations only on the engine start frame, not the agent tool', () => {
  const args = { path: '/work', agent: 'claude', space: randomUUID() };
  const confirmed = [randomUUID()];
  const from = { machine: randomUUID(), session: 'parent' };
  expect(agentToolArgs.open_session.safeParse({ ...args, confirmed }).success).toBe(false);
  expect(
    agentCall.safeParse({
      id: randomUUID(),
      task: null,
      from,
      body: { tool: 'open_session', args, confirmed },
    }).success,
  ).toBe(true);
});
