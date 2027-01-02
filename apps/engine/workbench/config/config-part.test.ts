import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { LinksReplaced } from '@conduit/workspace/contracts/links-replaced';
import { CONFIG_AREAS, type ConfigOp } from '@conduit/workspace/contracts/machine-config';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { beforeEach, expect, it } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { localReach } from '../reach';
import { fakeConfigDeps } from './config-deps.fake';
import { createConfigPart } from './config-part';
import { createConfigService } from './config-service';
import { createLinksReplaced } from './links-replaced';

const own: Principal = { person: 'nima', device: 'phone', via: 'client' };
const laptop: Principal = { person: 'nima', device: 'laptop', via: 'client' };
const agent: Principal = { person: 'nima', device: 'mac', via: 'agent', session: 's' };
const ben: Principal = { person: 'ben', device: 'pixel', via: 'client' };
const reach = localReach(() => []);

let file: string;
beforeEach(() => {
  const dir = path.join(testTempDir('conduit-config-part-'), 'network');
  mkdirSync(dir);
  file = path.join(dir, 'links-replaced.json');
});

function setup(machine: string | null = 'mac') {
  let signedIn: string | null = null;
  const person = async () => signedIn;
  /** As access-check.ts answers: the owner's agents may change some machine settings too,
   * and a guest with Control may do everything but that. */
  let owner = 'nima';
  const access: Pick<AccessCheck, 'decide'> = {
    decide: (who, action, on) =>
      on.kind === 'machine' && (who.person === owner || action !== 'machine.settings')
        ? { ok: true, files: who.person === owner && who.via === 'client' ? 'owner' : 'filtered' }
        : { ok: false, error: 'no_access' },
  };
  const { deps, flush } = fakeConfigDeps();
  const { audit, launchers } = deps;
  const { list } = launchers;
  const config = createConfigService(deps);
  const links = createLinksReplaced(file);
  const part = (who: Principal | 'local') => {
    const got: HostToWebview[] = [];
    const emit = (message: HostToWebview) => void got.push(message);
    const made = createConfigPart({
      config,
      links,
      access,
      machine: () => machine,
      person,
      who,
      emit,
    });
    const ask = async (name: string, ...args: unknown[]) => made.call(name, args, reach);
    return { ask, got, part: made };
  };
  return {
    config,
    part,
    flush,
    list,
    policy: deps.policy,
    audit,
    giveAway: () => (owner = 'ben'),
    signIn: (who: string | null) => (signedIn = who),
  };
}
const get: ConfigOp = { op: 'launchers.get' };
const toLead = {
  kind: 'assignment',
  point: { kind: 'default' },
  assignment: { profileId: 'lead', exceptions: [], onScreenOnly: false },
};

it("serves settings and the replaced links to this computer and its owner's clients", async () => {
  const t = setup();
  for (const who of ['local', own] as const) {
    const { ask } = t.part(who);
    expect(await ask('config', get)).toMatchObject({ ok: true, result: { op: 'launchers' } });
    expect(await ask('config', { op: 'policy.get' })).toMatchObject({ result: { op: 'policy' } });
    expect(await ask('linksReplaced.get')).toEqual({ ok: true, value: null });
  }
});

it.each([
  ["the owner's own agent", agent],
  ['a guest with Control', ben],
])('refuses %s everything, and tells them of no change', async (_, who) => {
  const t = setup();
  const other = t.part(who);
  const asked: [string, ...unknown[]][] = [
    ['config', get],
    ['config', { op: 'projectSetup.get' }],
    [
      'config',
      {
        op: 'projectSetup.plan',
        request: { action: 'remove', cli: 'claude', path: '/repo', entryScope: 'project' },
      },
    ],
    ['config', { op: 'projectSetup.apply', planId: 'plan-1' }],
    ['config', { op: 'launchers.add', commandLine: 'demo', label: null }],
    ['config', { op: 'policy.get' }],
    ['config', { op: 'policy.set', baseRev: 'policy', edit: toLead, confirmed: [] }],
    ['config', { op: 'policy.batch.review', requestId: 'review-1', edits: [toLead] }],
    [
      'config',
      {
        op: 'policy.batch.save',
        requestId: 'save-1',
        edits: [toLead],
        editToken: 'token',
        digest: 'a'.repeat(64),
        confirmed: [],
      },
    ],
    ['config', { op: 'policy.retry', baseRev: 'policy' }],
    ['config', { op: 'grant.revoke', id: 'grant' }],
    ['linksReplaced.get'],
    ['linksReplaced.dismiss', null],
  ];
  for (const [name, ...args] of asked)
    await expect(other.ask(name, ...args), name).rejects.toMatchObject({ kind: 'not_found' });
  expect(t.list).not.toHaveBeenCalled();
  for (const port of Object.values(t.policy)) expect(port).not.toHaveBeenCalled();
  t.config.changed('launchers');
  t.config.changed('policy');
  t.flush();
  expect(other.got).toEqual([]);
});

it('tells every client of the owner what changed, once, while it is theirs', async () => {
  const t = setup();
  const [desktop, phone] = [t.part('local'), t.part(own)];
  await phone.ask('config', { op: 'launchers.add', commandLine: 'demo', label: null });
  t.config.changed('launchers');
  t.flush();
  const change = { type: 'config:changed', revs: { launchers: expect.any(String) } };
  expect(desktop.got).toEqual([change]);
  expect(phone.got).toEqual([change]);

  desktop.part.close();
  t.giveAway();
  t.config.changed('launchers');
  t.flush();
  expect([desktop.got.length, phone.got.length]).toEqual([1, 1]);
});

it('reads nothing for a change that nobody is there to hear', () => {
  const t = setup();
  for (const area of CONFIG_AREAS) t.config.changed(area);
  t.flush();
  expect(t.list).not.toHaveBeenCalled();
});

it('writes who changed what from another device, and nothing for this computer', async () => {
  const t = setup();
  await t.part('local').ask('config', { op: 'launchers.add', commandLine: 'demo', label: null });
  expect(t.audit).not.toHaveBeenCalled();
  await t.part(own).ask('config', { op: 'launchers.add', commandLine: 'demo', label: null });
  expect(t.audit).toHaveBeenCalledWith({ kind: 'config.set', peer: 'phone', target: 'launchers' });
});

it('applies a set-up plan only for the device that was shown it', async () => {
  const t = setup();
  await t.part(own).ask('config', { op: 'setup.plan', request: { action: 'setup' } });
  const apply = { op: 'setup.apply', planId: 'plan' };
  expect(await t.part(laptop).ask('config', apply)).toMatchObject({ error: 'not_found' });
  expect(await t.part(own).ask('config', apply)).toMatchObject({ ok: true });
});

it('refuses an operation it does not know before anything runs', async () => {
  const { ask } = setup().part('local');
  for (const args of [[], [{ op: 'nope' }], [get, get], [{ ...get, more: 1 }]])
    await expect(ask('config', ...args), JSON.stringify(args)).rejects.toMatchObject({
      kind: 'invalid',
    });
});

const left: LinksReplaced = {
  machines: [
    { id: 'm1', name: 'Mini', system: 'macOS' },
    { id: 'm2', name: 'Tower', system: null },
  ],
  people: [{ id: 'p1', name: 'Ben' }],
  undelivered: [],
  rules: [],
  unreadable: [],
};

it('keeps what is left of the notice, and forgets it when all of it is dismissed', async () => {
  writeFileSync(file, JSON.stringify(left));
  const { ask } = setup().part(own);
  expect(await ask('linksReplaced.get')).toEqual({ ok: true, value: left });
  const [, tower] = left.machines;
  const after = { ...left, machines: [tower] };
  expect(await ask('linksReplaced.dismiss', 'm1')).toEqual({ ok: true, value: after });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(after);
  await ask('linksReplaced.dismiss', 'm2');
  expect(await ask('linksReplaced.dismiss', 'p1')).toEqual({ ok: true, value: null });
  expect(await setup().part(own).ask('linksReplaced.get')).toEqual({ ok: true, value: null });

  writeFileSync(file, JSON.stringify(left));
  expect(await ask('linksReplaced.dismiss', null)).toEqual({ ok: true, value: null });
  expect(await ask('linksReplaced.get')).toEqual({ ok: true, value: null });
});

it('says so when the notice cannot be read, and leaves the file as it is', async () => {
  writeFileSync(file, '{"machines":');
  const { ask } = setup().part(own);
  expect(await ask('linksReplaced.get')).toMatchObject({ ok: false });
  expect(await ask('linksReplaced.dismiss', 'm1')).toMatchObject({ ok: false });
  expect(readFileSync(file, 'utf8')).toBe('{"machines":');
});

const stored = () => JSON.parse(readFileSync(file, 'utf8'));
const shown = { ok: true, value: left };
const none = { ok: true, value: null };

it("a second person on this computer gets no notice and can't dismiss it", async () => {
  writeFileSync(file, JSON.stringify(left));
  const t = setup();
  const { ask } = t.part('local');
  t.signIn('nima');
  expect(await ask('linksReplaced.get')).toEqual(shown);
  t.signIn('ben');
  expect(await ask('linksReplaced.get')).toEqual(none);
  expect(await ask('linksReplaced.dismiss', 'm1')).toEqual(none);
  expect(await ask('linksReplaced.dismiss', null)).toEqual(none);
  expect(stored()).toEqual({ ...left, person: 'nima' });
});

it('the first person still gets it after someone else was signed in', async () => {
  writeFileSync(file, JSON.stringify(left));
  const t = setup();
  const { ask } = t.part('local');
  for (const [who, answer] of [
    ['nima', shown],
    ['ben', none],
    [null, none],
    ['nima', shown],
  ] as const) {
    t.signIn(who);
    expect(await ask('linksReplaced.get'), String(who)).toEqual(answer);
  }
});

it('signed out before anyone signed in, it is shown', async () => {
  writeFileSync(file, JSON.stringify(left));
  const t = setup();
  const { ask } = t.part('local');
  expect(await ask('linksReplaced.get')).toEqual(shown);
  expect(stored()).toEqual(left);
  t.signIn('nima');
  await ask('linksReplaced.get');
  t.signIn(null);
  expect(await ask('linksReplaced.get')).toEqual(none);
});

it('the answer never carries the person', async () => {
  writeFileSync(file, JSON.stringify({ ...left, person: 'nima' }));
  const t = setup();
  const { ask } = t.part('local');
  t.signIn('nima');
  expect(await ask('linksReplaced.get')).toStrictEqual(shown);
  const after = { ...left, machines: [left.machines[1]] };
  expect(await ask('linksReplaced.dismiss', 'm1')).toStrictEqual({ ok: true, value: after });
  expect(stored()).toEqual({ ...after, person: 'nima' });
});

it('offline, its owner still gets it', async () => {
  writeFileSync(file, JSON.stringify({ ...left, person: 'nima' }));
  // The live network names no machine while the Cloud can't be reached.
  const t = setup(null);
  const { ask } = t.part('local');
  t.signIn('nima');
  expect(await ask('linksReplaced.get')).toEqual(shown);
});

it.runIf(process.platform !== 'win32')(
  'answers the notice when it cannot be bound, and binds it on a later call',
  async () => {
    writeFileSync(file, JSON.stringify(left));
    const t = setup();
    const { ask } = t.part('local');
    t.signIn('nima');
    chmodSync(path.dirname(file), 0o500);
    try {
      expect(await ask('linksReplaced.get')).toEqual(shown);
      expect(stored()).toEqual(left);
    } finally {
      chmodSync(path.dirname(file), 0o700);
    }
    expect(await ask('linksReplaced.get')).toEqual(shown);
    expect(stored()).toEqual({ ...left, person: 'nima' });
  },
);

it('answers a stale save with what is there now, and writes and checks nothing', async () => {
  const { deps } = fakeConfigDeps();
  const values = DEFAULT_SETTINGS;
  const rules = { rev: 'now', rows: [], spaces: [], controllers: [] };
  const service = createConfigService({
    ...deps,
    settings: { ...deps.settings, remoteView: () => ({ rev: 'now', values }) },
    rules: { ...deps.rules, view: () => ({ op: 'sessionRules' as const, ...rules }) },
  });
  const save = (op: ConfigOp) => service.run({ id: 'phone', name: 'Phone' }, op);
  const old = { baseRev: 'old', confirmed: [] };
  expect(save({ op: 'settings.set', patch: { trackCwd: false }, ...old })).toMatchObject({
    error: 'stale',
    current: { op: 'settings', rev: 'now' },
  });
  expect(save({ op: 'sessionRules.set', sessionId: 's', assignment: null, ...old })).toMatchObject({
    error: 'stale',
    current: { op: 'sessionRules', rev: 'now' },
  });
  expect(deps.settings.setChecked).not.toHaveBeenCalled();
  expect(deps.rules.review).not.toHaveBeenCalled();
  expect(deps.rules.saveAssignment).not.toHaveBeenCalled();
  expect(deps.audit).not.toHaveBeenCalled();
});

it('binds one use of a project setup plan to the requesting device and open project for ten minutes', () => {
  const { deps, flush } = fakeConfigDeps();
  let open = true;
  const other: string[] = [];
  let now = 0;
  let writes = 0;
  const service = createConfigService({
    ...deps,
    projectSetup: {
      homes: () => (open ? ['/repo', ...other] : []),
      status: () => [],
      now: () => now,
      prepare: () => ({
        file: '/repo/.mcp.json',
        apply: () => {
          writes++;
          return { ok: true };
        },
      }),
    },
  });
  const phone = { id: 'phone' };
  const plan = () => {
    const r = service.run(phone, {
      op: 'projectSetup.plan',
      request: { action: 'remove', cli: 'claude', path: '/repo', entryScope: 'project' },
    });
    if (!r.ok || r.result.op !== 'projectSetupPlan') throw Error('missing plan');
    return { op: 'projectSetup.apply', planId: r.result.plan.id } as const;
  };
  const changes: object[] = [];
  service.onChanged((revs) => changes.push(revs));
  const first = plan();
  expect(service.run({ id: 'laptop' }, first)).toMatchObject({ error: 'not_found' });
  expect(service.run(phone, first)).toMatchObject({
    result: { op: 'projectSetupApplied', result: { ok: true } },
  });
  flush();
  expect(changes).toMatchObject([{ setup: expect.any(String) }]);
  expect(service.run(phone, first)).toMatchObject({ error: 'not_found' });
  const expired = plan();
  now += 600000;
  expect(service.run(phone, expired)).toMatchObject({ error: 'stale' });
  const previous = plan();
  other.push('/another');
  expect(service.run(phone, previous)).toMatchObject({ error: 'stale' });
  const closed = plan();
  open = false;
  expect(service.run(phone, closed)).toMatchObject({ error: 'stale' });
  expect(writes).toBe(1);
});
