import { serializeGrantsFile } from '@conduit/workspace/conduit-mcp/policy-file';
import { BUILT_IN_PROFILES } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type { Assignment, Grant, Profile } from '@conduit/workspace/conduit-mcp/policy-types';
import { DEFAULT_TOOL_POLICY } from '@conduit/workspace/conduit-mcp/tool-policy';
import type { RemotePolicyEdit } from '@conduit/workspace/conduit-mcp/ui-types';
import type {
  ConfigOp,
  ConfigReply,
  Consequence,
} from '@conduit/workspace/contracts/machine-config';
import { describe, expect, it, vi } from 'vitest';
import type { PolicyIo } from '../../conduit-mcp/permissions/policy-file-fs';
import { createPolicyPort } from '../../conduit-mcp/permissions/policy-port';
import { createPolicyService } from '../../conduit-mcp/permissions/policy-service';
import { fakeConfigDeps } from './config-deps.fake';
import { createConfigService, type SessionRulesPort } from './config-service';

const SECRET = '/home/nima/.conduit/policy.json';
const created = '2026-12-01T00:00:00.000Z';
const permission: Grant = {
  id: 'grant-1',
  who: { kind: 'cli', cli: 'codex' },
  tool: 'open_session',
  on: { kind: 'anywhere' },
  for: 'until-revoked',
  anchorSessionId: null,
  createdAt: created,
  expiresAt: null,
  lastUsedAt: null,
  state: 'active',
  endedAt: null,
  requestId: null,
};

function setup({ running = true, policyText = null as string | null } = {}) {
  let ids = 0;
  let full = false;
  const io = (text: string | null): PolicyIo & { text: string | null } => ({
    text,
    read() {
      return this.text;
    },
    writeSync(next) {
      if (full) throw new Error(`ENOSPC: ${SECRET}`);
      this.text = next;
      return true;
    },
  });
  const files = {
    policy: io(policyText),
    lastGood: io(null),
    grants: io(serializeGrantsFile({ version: 1, grants: [permission] })),
  };
  const { deps, flush } = fakeConfigDeps();
  const service = createPolicyService({
    policyIo: files.policy,
    lastGoodIo: files.lastGood,
    grantsIo: files.grants,
    activityIo: {
      append() {},
      read: () => '',
      list: () => [],
      remove() {},
      readArgs: () => null,
      writeArgs() {},
    },
    hasSession: () => true,
    sessionPolicyGeneration: () => 0,
    peerKnown: () => null,
    grantBindingsCurrent: () => true,
    now: () => Date.parse(created),
    monotonicNow: () => 0,
    newId: () => `id-${++ids}`,
    setTimer: () => 0,
    clearTimer() {},
    warn() {},
    legacy: () => ({ global: DEFAULT_TOOL_POLICY, byCli: {}, sessions: [] }),
    launchedCli: () => 'codex',
    onChanged: () => config.changed('policy'),
  });
  const recheck = vi.fn();
  const agents = [{ sessionId: 's', launchedCli: 'codex' as const }];
  const policy = createPolicyPort({
    service,
    validateBatchEntry: () => true,
    sessions: () => agents,
    running: () => (running ? agents : []),
    recheck,
  });
  const rules: SessionRulesPort = {
    view: () => ({
      op: 'sessionRules',
      rev: service.ui([]).editToken,
      spaces: [],
      controllers: [],
      rows: agents.map(({ sessionId }) => ({
        sessionId,
        assignment: null,
        inheritedPoint: { kind: 'default' },
        inheritedProfileId: 'worker',
      })),
    }),
    review: (sessionId, assignment, rev) =>
      service.reviewLocalPolicy(
        { kind: 'assignment', point: { kind: 'session', sessionId }, assignment },
        rev,
      ),
    saveAssignment: service.saveAssignment,
  };
  const config = createConfigService({ ...deps, policy, rules });
  service.start();
  const told: string[] = [];
  config.onChanged(({ policy: rev }) => rev && told.push(rev));
  const run = (op: ConfigOp): ConfigReply => config.run({ id: 'phone', name: 'Phone' }, op);
  const read = (reply = run({ op: 'policy.get' })) => {
    if (!reply.ok || reply.result.op !== 'policy') throw new Error(JSON.stringify(reply));
    return reply.result;
  };
  const set = (edit: RemotePolicyEdit, confirmed: Consequence[] = [], baseRev = read().rev) =>
    run({ op: 'policy.set', baseRev, edit, confirmed });
  const saved = () => `${files.policy.text}\n${files.grants.text}`;
  const { audit } = deps;
  return {
    service,
    port: policy,
    run,
    read,
    set,
    saved,
    flush,
    told,
    audit,
    recheck,
    files,
    fill: () => (full = true),
  };
}

const rule = (patch: Partial<Assignment> = {}): Assignment => ({
  profileId: 'worker',
  exceptions: [],
  onScreenOnly: false,
  ...patch,
});
const ruleWith = (exception: Assignment['exceptions'][number]) => rule({ exceptions: [exception] });
// Observer may not open files at all, so only the space gives something to lose.
const ruleWithBoth = (...exceptions: Assignment['exceptions']) =>
  rule({ profileId: 'observer', exceptions });
const ALLOWED_SPACE: Assignment['exceptions'][number] = {
  tool: 'open_file',
  scope: { kind: 'space', projectId: 'p' },
  rule: { decision: 'allow' },
};
const deniedAt = (scope: Assignment['exceptions'][number]['scope']) => ({
  tool: 'open_file' as const,
  scope,
  rule: { decision: 'deny' as const },
});
const byDefault = (assignment: Assignment | null): RemotePolicyEdit => ({
  kind: 'assignment',
  point: { kind: 'default' },
  assignment,
});
const lead = byDefault(rule({ profileId: 'lead' }));
const observer = byDefault(rule({ profileId: 'observer' }));
const role: Profile = { ...BUILT_IN_PROFILES[1], id: 'p-role', name: 'Role', builtIn: false };

it('reads the policy, and saves an edit for the machine to follow', () => {
  const t = setup();
  const before = t.read();
  expect(before.policy.batchEdits).toBe(true);
  expect(before.policy.profiles.map(({ id }) => id)).toEqual(['observer', 'worker', 'lead']);
  const after = t.read(t.set(lead));
  expect(after.rev).not.toBe(before.rev);
  expect(after.policy.assignments).toEqual([
    { point: { kind: 'default' }, assignment: rule({ profileId: 'lead' }) },
  ]);
  expect(t.saved()).toContain('"lead"');
  expect(t.recheck).toHaveBeenCalledOnce();
  expect(t.audit).toHaveBeenCalledExactlyOnceWith({
    kind: 'config.set',
    peer: 'phone',
    peerName: 'Phone',
    target: 'policy',
  });
});

it('saves and deletes a role', () => {
  const t = setup();
  const made = t.read(t.set({ kind: 'profile', profile: role }));
  expect(made.policy.profiles).toContainEqual(role);
  const gone = t.read(
    t.set({ kind: 'delete-profile', profileId: 'p-role', replacement: 'worker' }),
  );
  expect(gone.policy.profiles).not.toContainEqual(role);
});

it('answers a stale edit with the policy as it is now, and saves nothing', () => {
  const t = setup();
  const { rev } = t.read();
  t.service.saveAssignment(
    { kind: 'default' },
    rule({ profileId: 'lead' }),
    t.service.ui([]).editToken,
  );
  const before = t.saved();
  const current = t.read();
  expect(t.set(observer, ['agents_lose_access'], rev)).toMatchObject({
    ok: false,
    error: 'stale',
    current,
  });
  expect(t.run({ op: 'policy.retry', baseRev: rev })).toMatchObject({ error: 'stale', current });
  expect(t.saved()).toBe(before);
  expect(t.audit).not.toHaveBeenCalled();
});

it('has a new revision for every change, also when the policy is as it was before', () => {
  const t = setup();
  const revs = [t.read().rev];
  const local = (assignment: Assignment | null) => {
    t.service.saveAssignment({ kind: 'default' }, assignment, t.service.ui([]).editToken);
    revs.push(t.read().rev);
  };
  local(rule({ profileId: 'lead' }));
  local(null);
  expect(new Set(revs).size).toBe(3);
  t.flush();
  expect(t.told.at(-1)).toBe(revs[2]);
});

it('keeps an open edit when a permission, a session or its own rule ends, and still tells the readers', () => {
  const t = setup();
  const { rev } = t.read();
  const ends = [
    () => t.service.revokeGrant('grant-1'),
    () =>
      t.service.saveAssignment(
        { kind: 'session', sessionId: 's' },
        rule({ profileId: 'lead' }),
        t.service.ui([]).editToken,
      ),
    () => t.service.sessionEnded('s'),
    () => t.service.sessionEnded('other'),
  ];
  for (const end of ends) {
    end();
    expect(t.read().rev).toBe(rev);
  }
  t.flush();
  expect(t.told).toEqual([rev]);
  expect(t.set(lead, [], rev)).toMatchObject({ ok: true });
});

it.each<[string, RemotePolicyEdit, RemotePolicyEdit?]>([
  ['a weaker role', observer],
  [
    'one denied tool',
    byDefault(
      rule({
        exceptions: [
          {
            tool: 'send_message',
            scope: { kind: 'space', projectId: 'p' },
            rule: { decision: 'deny' },
          },
        ],
      }),
    ),
  ],
  [
    'a folder denied inside a space that was allowed',
    byDefault(ruleWithBoth(ALLOWED_SPACE, deniedAt({ kind: 'folder', path: '/work/secret' }))),
    byDefault(ruleWithBoth(ALLOWED_SPACE)),
  ],
  [
    'a file denied inside a space that was allowed',
    byDefault(ruleWithBoth(ALLOWED_SPACE, deniedAt({ kind: 'path', path: '/work/a.ts' }))),
    byDefault(ruleWithBoth(ALLOWED_SPACE)),
  ],
  [
    'a session denied inside a space that was allowed',
    byDefault(ruleWithBoth(ALLOWED_SPACE, deniedAt({ kind: 'session', sessionId: 'other' }))),
    byDefault(ruleWithBoth(ALLOWED_SPACE)),
  ],
  [
    'an exception that went away',
    byDefault(ruleWithBoth()),
    byDefault(ruleWithBoth(ALLOWED_SPACE)),
  ],
  [
    'a narrower reach',
    byDefault(
      rule({
        exceptions: [
          { tool: 'close_session', scope: { kind: 'anywhere' }, rule: { reach: 'self' } },
        ],
      }),
    ),
  ],
])('asks before %s takes access from an agent that runs', (_, edit, from) => {
  const t = setup();
  if (from) t.read(t.set(from, ['agents_lose_access']));
  t.audit.mockClear();
  const before = t.saved();
  const asked = { ok: false, error: 'needs_confirmation', consequences: ['agents_lose_access'] };
  expect(t.set(edit)).toMatchObject(asked);
  expect(t.set(edit, ['native_launch'])).toMatchObject(asked);
  expect(t.saved()).toBe(before);
  expect(t.audit).not.toHaveBeenCalled();
  expect(t.set(edit, ['agents_lose_access'])).toMatchObject({ ok: true });
  expect(t.saved()).not.toBe(before);
});

it.each<
  [string, Assignment['exceptions'][number]['rule'], Assignment['exceptions'][number]['rule']]
>([
  ['when it may act', { when: 'always' }, { when: 'viewing' }],
  ['whether it may move a file', { move: 'yes' }, { move: 'no' }],
])('asks before it narrows %s', (_, wide, narrow) => {
  const t = setup();
  const files = (rule: typeof wide) =>
    byDefault(ruleWith({ tool: 'open_file', scope: { kind: 'anywhere' }, rule }));
  expect(t.set(files(wide))).toMatchObject({ ok: true });
  expect(t.set(files(narrow))).toMatchObject({ consequences: ['agents_lose_access'] });
});

it('writes nothing down for a save that changes nothing', () => {
  const t = setup();
  t.read(t.set(lead));
  t.read(t.set(lead));
  expect(t.audit).toHaveBeenCalledOnce();
});

it('does not ask when no agent runs', () => {
  expect(setup({ running: false }).set(observer)).toMatchObject({ ok: true });
});

it('asks before agent programs start in another way, and for both at once', () => {
  const t = setup();
  const native: Profile = { ...role, nativeModes: { claude: 'unset', codex: 'workspace-write' } };
  t.read(t.set({ kind: 'profile', profile: native }, ['native_launch']));
  const before = t.saved();
  const starts = byDefault(rule({ profileId: 'p-role', applyNative: true }));
  expect(t.set(starts)).toMatchObject({
    error: 'needs_confirmation',
    consequences: ['native_launch'],
  });
  const weaker = byDefault(rule({ profileId: 'observer', applyNative: true }));
  expect(t.set(weaker)).toMatchObject({ consequences: ['agents_lose_access', 'native_launch'] });
  expect(t.set(weaker, ['agents_lose_access'])).toMatchObject({ consequences: ['native_launch'] });
  expect(t.saved()).toBe(before);
  expect(t.set(starts, ['native_launch'])).toMatchObject({ ok: true });
});

it('takes back a permission by its id, and says when there is none', () => {
  const t = setup();
  expect(t.read().policy.grants).toHaveLength(1);
  expect(t.run({ op: 'grant.revoke', id: 'other' })).toMatchObject({ error: 'not_found' });
  expect(t.audit).not.toHaveBeenCalled();
  const after = t.read(t.run({ op: 'grant.revoke', id: 'grant-1' }));
  expect(after.policy.grants.filter(({ state }) => state === 'active')).toEqual([]);
  expect(t.recheck).toHaveBeenCalledOnce();
  expect(t.audit).toHaveBeenCalledOnce();
});

it('sends no path and no error text of the machine when a save fails', () => {
  const t = setup();
  t.fill();
  const failed = t.set(lead);
  expect(failed).toMatchObject({ ok: false, error: 'unavailable' });
  const kept = t.run({ op: 'grant.revoke', id: 'grant-1' });
  const view = t.read(kept);
  expect(view.policy.saveError).toBe('Some rules are not saved yet.');
  const retried = t.run({ op: 'policy.retry', baseRev: view.rev });
  expect(JSON.stringify([failed, kept, retried, t.read()])).not.toMatch(
    /ENOSPC|policy\.json|\/home/,
  );
});

it('serves an unreadable policy as read-only, without saying which file or why', () => {
  const t = setup({ policyText: `{"broken": "${SECRET}"` });
  const view = t.read();
  expect(view.policy.readOnly).toBe(true);
  expect(view.policy.saveError).toBe('The rules on this machine can’t be read.');
  expect(JSON.stringify(view)).not.toMatch(/policy\.json|\/home/);
  expect(t.set(lead)).toMatchObject({ error: 'unavailable' });
});

describe('the rules of one session', () => {
  const setRule = (t: ReturnType<typeof setup>, assignment: Assignment, confirmed: Consequence[]) =>
    t.run({
      op: 'sessionRules.set',
      sessionId: 's',
      baseRev: t.service.ui([]).editToken,
      assignment,
      confirmed,
    });

  it('asks before they take access from an agent that runs', () => {
    const t = setup();
    t.read(t.set(lead));
    const before = t.saved();
    const weaker = rule({ profileId: 'observer' });
    const asked = { error: 'needs_confirmation', consequences: ['agents_lose_access'] };
    expect(setRule(t, weaker, [])).toMatchObject(asked);
    expect(setRule(t, weaker, ['native_launch'])).toMatchObject(asked);
    expect(t.saved()).toBe(before);
    expect(setRule(t, weaker, ['agents_lose_access'])).toMatchObject({ ok: true });
    expect(t.saved()).not.toBe(before);
  });

  it('asks about both at once when agents also start in another way', () => {
    const t = setup();
    const native: Profile = {
      ...role,
      ...{ rules: BUILT_IN_PROFILES[0].rules },
      nativeModes: { claude: 'unset', codex: 'workspace-write' },
    };
    t.read(t.set({ kind: 'profile', profile: native }, ['native_launch']));
    const next = rule({ profileId: 'p-role', applyNative: true });
    expect(setRule(t, next, [])).toMatchObject({
      consequences: ['agents_lose_access', 'native_launch'],
    });
    expect(setRule(t, next, ['agents_lose_access'])).toMatchObject({
      consequences: ['native_launch'],
    });
  });

  it('saves without asking when nothing is lost', () => {
    expect(setRule(setup(), rule({ profileId: 'lead' }), [])).toMatchObject({ ok: true });
  });
});

it('says a save that never reached its file, also for a permission taken back', () => {
  const t = setup();
  t.fill();
  expect(t.run({ op: 'grant.revoke', id: 'grant-1' })).toMatchObject({ ok: true });
  expect(t.audit).toHaveBeenCalledOnce();
});

it('keeps the notice about the old rules on this machine', () => {
  const t = setup();
  const view = t.port.view();
  vi.spyOn(t.port, 'view').mockReturnValue({
    ...view,
    policy: { ...view.policy, migration: { summary: [], onScreenOnly: [] } as never },
  });
  expect(t.read().policy.migration).toBeNull();
});

it('saves a role, launcher assignment and session assignment in one remote write', () => {
  const t = setup();
  const write = vi.spyOn(t.files.policy, 'writeSync');
  const before = t.read();
  const edits = [
    { kind: 'profile', profile: role },
    {
      kind: 'assignment',
      point: { kind: 'cli', cli: 'codex' },
      assignment: rule({ profileId: role.id }),
    },
    {
      kind: 'assignment',
      point: { kind: 'session', sessionId: 's' },
      assignment: rule({ profileId: role.id }),
    },
  ] as const;
  const reply = t.run({ op: 'policy.batch.review', requestId: 'review-1', edits: [...edits] });
  expect(reply).toMatchObject({ ok: true, result: { op: 'policyBatchReview' } });
  if (!reply.ok || reply.result.op !== 'policyBatchReview') return;
  expect(write).not.toHaveBeenCalled();
  const { editToken, digest, consequences } = reply.result;
  const after = t.read(
    t.run({
      op: 'policy.batch.save',
      requestId: 'save-1',
      edits: [...edits],
      editToken,
      digest,
      confirmed: consequences,
    }),
  );
  expect(write).toHaveBeenCalledOnce();
  expect(after.policy.editToken).not.toBe(before.policy.editToken);
  expect(after.policy.assignments).toHaveLength(2);
});

it.each([
  ['access loss', observer, 'agents_lose_access'],
  ['native launch', byDefault(rule({ applyNative: true })), 'native_launch'],
] as const)('refuses unconfirmed %s without changing the file', (_, edit, consequence) => {
  const t = setup();
  const before = t.saved();
  const edits = [edit];
  const reply = t.run({ op: 'policy.batch.review', requestId: 'review-1', edits });
  expect(reply).toMatchObject({
    ok: true,
    result: { op: 'policyBatchReview', consequences: expect.arrayContaining([consequence]) },
  });
  if (!reply.ok || reply.result.op !== 'policyBatchReview') return;
  const { editToken, digest } = reply.result;
  expect(
    t.run({
      op: 'policy.batch.save',
      requestId: 'save-1',
      edits,
      editToken,
      digest,
      confirmed: [],
    }),
  ).toMatchObject({
    ok: false,
    error: 'needs_confirmation',
    consequences: expect.arrayContaining([consequence]),
  });
  expect(t.saved()).toBe(before);
});
