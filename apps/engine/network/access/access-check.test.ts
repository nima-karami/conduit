import { randomUUID } from 'node:crypto';
import {
  type AccessSnapshot,
  type Grant,
  type Principal,
  type RemoteAction,
  type Resource,
  SNAPSHOT_LIFETIME_MS,
  SNAPSHOT_TYPE,
} from '@conduit/protocol/network/access';
import { publicJwk as schema } from '@conduit/protocol/network/identity';
import { signJws } from '@conduit/protocol/network/verify';
import { calculateJwkThumbprint } from 'jose';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createAccessCheck } from './access-check';

const engine = randomUUID(),
  owner = randomUUID(),
  device = randomUUID(),
  other = randomUUID(),
  otherDevice = randomUUID(),
  network = randomUUID();
const machine = { kind: 'machine', id: engine } as const;
const session = { kind: 'session', machine: engine, session: 'raw-1' } as const;
const who: Principal = { person: owner, device, via: 'client' };
const guest: Principal = { person: other, device: otherDevice, via: 'client' };
const agent: Principal = { ...who, via: 'agent', session: 'raw-2' };
const grant = (level: Grant['level'], on: Resource = machine): Grant => ({
  id: randomUUID(),
  network,
  to: other,
  on,
  level,
  by: owner,
  agentsToo: false,
  at: 1,
});
const issuer = 'https://cloud.test';
async function fixture(fault = vi.fn()) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const key = schema.parse({ kty, crv, x, y });
  const kid = await calculateJwkThumbprint(key);
  let now = 1000,
    enabled = true,
    task = false;
  let departure: ReadonlySet<string> | undefined;
  const keys = { keys: [{ ...key, kid }] };
  const readKeys = vi.fn(async () => keys);
  const check = createAccessCheck({
    fault,
    engine,
    owner,
    issuer,
    keys: readKeys,
    clock: () => now,
    remoteEnabled: () => enabled,
    activeTask: () => task,
    departureLimits: (person, target) =>
      person === guest.person && target === session.session ? departure : undefined,
    ownersOnly: (id) => id === 'setup',
  });
  const sign = (data: Partial<AccessSnapshot> = {}) =>
    signJws(
      {
        iss: issuer,
        engine,
        owner,
        revision: 2,
        grants: [],
        spaces: [],
        ownDevices: [device, engine],
        revokedDevices: [],
        issuedAt: now,
        ...data,
      },
      SNAPSHOT_TYPE,
      pair.privateKey,
      kid,
    );
  const apply = async (data: Partial<AccessSnapshot> = {}) => check.apply(await sign(data));
  return {
    check,
    keys,
    readKeys,
    sign,
    apply,
    tick: (ms: number) => {
      now += ms;
    },
    off: () => {
      enabled = false;
    },
    depart: (blocked: Grant) => {
      departure = new Set([`${blocked.id}:${blocked.at}`]);
    },
    link: () => {
      task = true;
    },
  };
}
const levels = {
  list: 1,
  view: 1,
  'files.read': 1,
  'files.write': 2,
  'git.write': 2,
  type: 2,
  answer: 2,
  stop: 2,
  'session.edit': 2,
  'session.start': 3,
  'folders.browse': 3,
  'machine.settings': 4,
  message: 2,
  localhost: 2,
} satisfies Record<Exclude<RemoteAction, 'task.report' | 'task.cancel'>, number>;
describe('access matrix', () => {
  it.each(Object.entries(levels))(
    '%s checks every principal and fails closed',
    async (action, minimum) => {
      const { check, apply, tick, off } = await fixture();
      const decide = (person: Principal) =>
        check.decide(person, action as RemoteAction, minimum >= 3 ? machine : session);
      expect(decide(who).ok).toBe(false);
      for (const [i, level] of (['view', 'control', 'control-start'] as const).entries()) {
        expect((await apply({ grants: [grant(level)], revision: i + 2 })).ok).toBe(true);
        expect(decide(who)).toEqual({ ok: true, files: 'owner' });
        expect(decide(agent)).toEqual({ ok: true, files: 'filtered' });
        expect(decide(guest)).toEqual(
          i + 1 >= minimum ? { ok: true, files: 'filtered' } : { ok: false, error: 'no_access' },
        );
      }
      await apply({ revision: 5 });
      expect(decide(guest).ok).toBe(false);
      tick(61000);
      expect(decide(who)).toEqual({ ok: false, error: 'stale' });
      off();
      expect(decide(who)).toEqual({ ok: false, error: 'remote_off' });
      check.close();
    },
  );
});
it.each(['task.report', 'message'] as const)(
  'denies %s through a task after the guest leaves',
  async (action) => {
    const { check, apply, link, depart } = await fixture();
    onTestFinished(() => check.close());
    const worker: Principal = { ...guest, via: 'agent', session: 'remote' };
    const oldGrant = { ...grant('control-start'), agentsToo: true };
    await apply({ grants: [oldGrant] });
    link();
    expect(check.decide(worker, action, session).ok).toBe(true);
    depart(oldGrant);
    expect(check.decide(worker, action, session)).toEqual({ ok: false, error: 'no_access' });
  },
);

it('checks current grants for a task cancel and denies a revoked reporting worker', async () => {
  const { check, apply, link, off } = await fixture();
  const worker: Principal = { ...guest, via: 'agent', session: 'remote' };
  await apply({ grants: [{ ...grant('control-start'), agentsToo: true }] });
  expect(check.decide(worker, 'task.cancel', machine).ok).toBe(true);
  expect(check.decide(guest, 'task.cancel', machine).ok).toBe(false);
  await apply({ revision: 3, grants: [{ ...grant('control'), agentsToo: true }] });
  expect(check.decide(worker, 'task.cancel', machine).ok).toBe(false);
  expect(check.decide(worker, 'task.cancel', session).ok).toBe(true);
  await apply({ revision: 4 });
  link();
  expect(check.decide(worker, 'message', session).ok).toBe(true);
  expect(check.decide(worker, 'task.cancel', session).ok).toBe(false);
  expect(check.decide(worker, 'task.report', session).ok).toBe(true);
  await apply({ revision: 5, revokedDevices: [worker.device] });
  expect(check.decide(worker, 'task.report', session)).toEqual({ ok: false, error: 'no_access' });
  off();
  expect(check.decide(worker, 'task.report', session)).toEqual({ ok: false, error: 'remote_off' });
  check.close();
});
it('refuses lower revisions, wrong signatures, wrong audience, revoked devices and stale replays', async () => {
  const { check, sign, apply, tick } = await fixture();
  const changed = vi.fn();
  check.onChanged(changed);
  const signed = await sign();
  expect((await check.apply(signed)).ok).toBe(true);
  expect((await apply({ revision: 1 })).ok).toBe(false);
  expect((await apply({ owner: other })).ok).toBe(false);
  expect((await apply({ engine: device })).ok).toBe(false);
  expect((await check.apply(await (await fixture()).sign())).ok).toBe(false);
  expect(changed).toHaveBeenCalledTimes(1);
  tick(61000);
  await check.apply(signed);
  expect(check.decide(who, 'type', session).ok).toBe(false);
  await apply({ revision: 3, revokedDevices: [device] });
  expect(check.decide(who, 'view', session).ok).toBe(false);
  check.close();
});
it('an agent keeps its owner’s reach while someone else types without granting that person another path', async () => {
  const { check, apply, link } = await fixture();
  await apply({ grants: [grant('control', session)] });
  expect(check.decide(guest, 'type', session).ok).toBe(true);
  expect(check.decide(guest, 'list', { ...session, session: 'other' }).ok).toBe(false);
  expect(check.decide(guest, 'folders.browse', machine).ok).toBe(false);
  expect(check.decide(agent, 'session.start', machine).ok).toBe(true);
  const worker: Principal = { ...guest, via: 'agent', session: 'remote' };
  expect(check.decide(worker, 'type', session).ok).toBe(false);
  link();
  expect(check.decide(worker, 'message', session).ok).toBe(true);
  expect(check.decide(worker, 'type', session).ok).toBe(false);
  await apply({
    revision: 3,
    grants: [{ ...grant('control', session), agentsToo: true }, grant('view')],
  });
  expect(check.decide(worker, 'type', session).ok).toBe(true);
  check.close();
});
it('only direct grants count toward sharing consent', async () => {
  const { check, apply } = await fixture();
  const id = randomUUID();
  const spaces = [{ id, people: [other], sessions: [session.session] }];
  await apply({ spaces, grants: [grant('view', { kind: 'space', id })] });
  expect(check.decide(guest, 'view', session).ok).toBe(true);
  expect(check.sees(other, session)).toBe(false);
  await apply({ revision: 3, spaces, grants: [grant('view', session)] });
  expect(check.sees(other, session)).toBe(true);
  await apply({ revision: 4, spaces, grants: [grant('view')] });
  expect(check.sees(other, session)).toBe(true);
  check.close();
});
it('a space only gives view of current sessions on this machine', async () => {
  const { check, apply } = await fixture();
  await apply({ spaces: [{ id: randomUUID(), people: [other], sessions: [session.session] }] });
  expect(check.decide(guest, 'view', session).ok).toBe(true);
  expect(check.decide(guest, 'type', session).ok).toBe(false);
  expect(check.decide(guest, 'view', { ...session, machine: device }).ok).toBe(false);
  await apply({ revision: 3 });
  expect(check.decide(guest, 'view', session).ok).toBe(false);
  check.close();
});

it('a newer access notice caps stale permission even when refresh hangs or older snapshots arrive', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const { check, tick, apply } = await fixture();
  onTestFinished(() => {
    check.close();
    vi.useRealTimers();
  });
  const grants = [grant('control')];
  await apply({ grants });
  const changed = vi.fn();
  check.onChanged(changed);
  expect(check.requireRevision(3)).toBe(true);
  tick(3000);
  vi.advanceTimersByTime(3000);
  expect(check.requireRevision(4)).toBe(true);
  expect(await apply({ revision: 3, grants })).toMatchObject({ ok: false, error: 'stale' });
  tick(1900);
  vi.advanceTimersByTime(1900);
  expect(check.decide(guest, 'type', session).ok).toBe(false);
  expect(changed).toHaveBeenCalledOnce();
  expect(await apply({ revision: 4, grants: [grant('view')] })).toMatchObject({ ok: true });
  expect(check.decide(guest, 'view', session).ok).toBe(true);
  expect(check.decide(guest, 'type', session).ok).toBe(false);
  expect(check.requireRevision(4)).toBe(false);
});

it.each(['notice', 'expiry'])(
  'invalidates before an early %s callback even when another listener throws',
  async (kind) => {
    vi.useFakeTimers();
    const fault = vi.fn();
    const { check, apply } = await fixture(fault);
    try {
      await apply();
      const second = vi.fn(() => check.decide(who, 'view', session).ok);
      check.onChanged(() => {
        throw Error('dispose');
      });
      check.onChanged(second);
      if (kind === 'notice') check.requireRevision(3);
      vi.advanceTimersByTime(kind === 'notice' ? 4000 : 60000);
      expect(second).toHaveReturnedWith(false);
      expect(fault).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      check.close();
    }
  },
);
it('rejects grants from other machines, bad owners, mismatched devices and session-scoped starts', async () => {
  const { check, apply, tick } = await fixture();
  expect((await apply({ owner: other })).ok).toBe(false);
  const elsewhere = randomUUID();
  await apply({
    grants: [
      grant('control', { ...session, machine: elsewhere }),
      grant('control-start', { kind: 'machine', id: elsewhere }),
    ],
  });
  expect(check.decide(guest, 'view', session).ok).toBe(false);
  expect(check.decide(guest, 'session.start', machine).ok).toBe(false);
  for (const action of ['session.start', 'folders.browse'] as const)
    expect(check.decide(who, action, session).ok).toBe(false);
  tick(1);
  await apply({ grants: [grant('control')] });
  expect(check.decide({ ...guest, device }, 'view', session).ok).toBe(false);
  tick(1);
  await apply({ ownDevices: [engine] });
  expect(check.decide(who, 'view', session).ok).toBe(false);
  tick(1);
  await apply({ revokedDevices: [engine] });
  expect(check.decide(who, 'view', session).ok).toBe(false);
  check.close();
});
it('remote-off notifies every stream immediately', async () => {
  const { check, apply, off } = await fixture();
  await apply();
  const observe = vi.fn(() => check.decide(who, 'view', session));
  check.onChanged(observe);
  off();
  check.refresh();
  expect(observe).toHaveReturnedWith({ ok: false, error: 'remote_off' });
  check.close();
});

it.each(['revision', 'cloud-loss', 'remote-off'] as const)(
  'ends an attached terminal and idle workbench on %s',
  async (mode) => {
    const { check, apply, off } = await fixture();
    vi.useFakeTimers();
    onTestFinished(() => {
      check.close();
      vi.useRealTimers();
    });
    expect((await apply({ grants: [grant('control', session)] })).ok).toBe(true);
    const { acceptChannel } = await import('../session/accept');
    const { createTerminalService } = await import('../session/terminal');
    const { createSizeArbiter } = await import('../../runtime/size-owner');
    const detached = vi.fn();
    const { createDesk } = await import('../session/desk');
    const terminal = createTerminalService({
      desk: createDesk(),
      here: vi.fn(),
      owner,
      machine: engine,
      activity: vi.fn(),
      input: () => true,
      canType: () => true,
      sizeOwner: createSizeArbiter({
        enrolled: true,
        announce: vi.fn(),
        apply: vi.fn(),
        currentSize: () => ({ cols: 80, rows: 24 }),
        now: Date.now,
        after: () => () => {},
      }),
      ended: async () => null,
      running: () => null,
      onOutput: () => () => {},
      observe: async () => ({ firstPaint: 'ready', size: { cols: 80, rows: 24 }, close: detached }),
    });
    onTestFinished(() => terminal.close());
    const key = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) } as const;
    const cert = {
      iss: issuer,
      kind: 'client',
      sub: otherDevice,
      person: other,
      serial: randomUUID(),
      iat: 0,
      exp: 999999,
      sign: key,
      encrypt: key,
    } as const;
    type Channel = import('@conduit/protocol/network/channel').Channel;
    function open(kind: 'terminal' | 'rpc') {
      let finish: Parameters<Channel['onClose']>[0] | undefined,
        deliver: Parameters<Channel['onMessage']>[0] | undefined;
      const close = vi.fn<Channel['close']>((err) => finish?.(err ?? null));
      acceptChannel(
        {
          machine: engine,
          access: check,
          resolve: () => [],
          dropped: () => {},
          open: (ch, who) => terminal.open(ch, who),
        },
        cert,
        {
          kind,
          name: kind === 'terminal' ? 'raw-1' : 'workbench',
          connectionId: '',
          onClose: (f) => {
            finish = f;
          },
          onMessage: (f) => {
            deliver = f;
          },
          mayStillSend: () => {},
          send: async () => {},
          close,
        },
      );
      return {
        close,
        attach: () => deliver?.(JSON.stringify({ t: 'attach', cols: 80, rows: 24 })),
      };
    }
    const idle = open('rpc'),
      view = open('terminal');
    await view.attach();
    expect(view.close).not.toHaveBeenCalled();
    if (mode === 'remote-off') {
      off();
      check.refresh();
    } else {
      if (mode === 'revision') check.requireRevision(3);
      vi.advanceTimersByTime(mode === 'revision' ? 4000 : 60000);
    }
    expect(detached).toHaveBeenCalledOnce();
    expect(view.close).toHaveBeenCalledOnce();
    expect(idle.close).toHaveBeenCalledOnce();
    expect(open('rpc').close).toHaveBeenCalledWith(mode === 'remote-off' ? 'remote_off' : 'stale');
  },
);
it('uses the current Cloud keys on every snapshot without reconnecting', async () => {
  const first = await fixture(),
    next = await fixture();
  try {
    expect((await first.apply()).ok).toBe(true);
    first.readKeys.mockResolvedValue(next.keys);
    expect((await first.check.apply(await next.sign({ revision: 3 }))).ok).toBe(true);
    expect((await first.apply({ revision: 4 })).ok).toBe(false);
    expect(first.readKeys).toHaveBeenCalledTimes(3);
  } finally {
    first.check.close();
    next.check.close();
  }
});

it("a session that is only the owner's is nobody else's, whatever they were given", async () => {
  const { check, apply } = await fixture();
  const setup = { ...session, session: 'setup' };
  const space = randomUUID();
  const answer = await apply({
    grants: [grant('control-start'), grant('control', setup)].map((g) => ({
      ...g,
      agentsToo: true,
    })),
    spaces: [{ id: space, people: [other], sessions: ['setup', 'raw-1'] }],
  });
  expect(answer).toMatchObject({ ok: true });
  const guestAgent: Principal = { ...guest, via: 'agent', session: 'raw-3' };
  for (const action of ['list', 'view', 'files.read', 'type', 'stop', 'message'] as const) {
    expect(check.decide(who, action, setup)).toEqual({ ok: true, files: 'owner' });
    for (const principal of [guest, guestAgent, agent]) {
      expect(check.decide(principal, action, session).ok).toBe(true);
      expect(check.decide(principal, action, setup)).toEqual({ ok: false, error: 'no_access' });
    }
  }
});

it('knows whether someone can reach anything here at all', async () => {
  const { check, apply, off } = await fixture();
  const guestAgent: Principal = { ...guest, via: 'agent', session: 'raw-3' };
  const reached = () => [who, guest, guestAgent].map(check.reaches);
  expect(reached()).toEqual([false, false, false]);
  await apply();
  expect(reached()).toEqual([true, false, false]);
  await apply({ revision: 3, grants: [grant('view', session)] });
  expect(reached()).toEqual([true, true, false]);
  await apply({ revision: 4, grants: [{ ...grant('view'), agentsToo: true }] });
  expect(reached()).toEqual([true, true, true]);
  await apply({ revision: 5, spaces: [{ id: randomUUID(), people: [other], sessions: [] }] });
  expect(reached()).toEqual([true, true, false]);
  await apply({ revision: 6, grants: [grant('view')], revokedDevices: [otherDevice] });
  expect(reached()).toEqual([true, false, false]);
  off();
  expect(reached()).toEqual([false, false, false]);
});

it('keeps an owner timer’s last verified decision without extending session access', async () => {
  const f = await fixture();
  expect((await f.apply()).ok).toBe(true);
  f.tick(SNAPSHOT_LIFETIME_MS + 1);
  expect(f.check.decide(who, 'type', session)).toEqual({ ok: false, error: 'stale' });
  expect(f.check.ownerTimer(owner, device)).toBe(true);
  expect(f.check.ownerTimer(other, otherDevice)).toBeUndefined();
  expect((await f.apply({ revokedDevices: [device] })).ok).toBe(true);
  f.tick(SNAPSHOT_LIFETIME_MS + 1);
  expect(f.check.ownerTimer(owner, device)).toBe(false);
  f.check.close();
});

it('stays shut with remote access off, whatever newer directory a restored Cloud sends', async () => {
  const { check, apply, off } = await fixture();
  onTestFinished(() => check.close());
  off();
  await apply({ revision: Date.now(), grants: [grant('control-start')] });
  for (const person of [who, guest])
    expect(check.decide(person, 'view', session)).toEqual({ ok: false, error: 'remote_off' });
});
