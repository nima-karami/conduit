import { describe, expect, it, vi } from 'vitest';
import { BUILT_IN_PROFILES } from '../../workspace/conduit-mcp/policy-profiles';
import type {
  Assignment,
  Grant,
  PolicyDecision,
  PolicyUiState,
} from '../../workspace/conduit-mcp/policy-types';
import type { ConfigReply, Consequence } from '../../workspace/contracts/machine-config';
import type {
  PermissionCalls,
  PermissionReply,
} from '../../workspace/contracts/machine-permissions';
import type { MachineRef, SettingsTarget } from '../settings/settings-target';
import {
  type MachinePolicy,
  type MachineSessionRules,
  machineActivity,
  machineMcpApi,
  machineSpaceName,
} from './machine-mcp-api';

const machine: MachineRef = { machineId: 'm-00000001', name: 'Laptop', state: 'up' };
const assignment: Assignment = { profileId: 'worker', exceptions: [], onScreenOnly: false };
const session = { kind: 'session', sessionId: 'one' } as const;
const view = (patch: Partial<PolicyUiState> = {}): PolicyUiState => ({
  editToken: 'the-machine’s-own',
  saveError: null,
  backupWarning: null,
  profiles: [...BUILT_IN_PROFILES],
  assignments: [],
  sessions: {},
  grants: [],
  legacy: { global: {}, byCli: {}, sessions: {} },
  readOnly: false,
  ...patch,
});
const policy = (rev = 'rules-1', patch: Partial<PolicyUiState> = {}): MachinePolicy => ({
  op: 'policy',
  rev,
  policy: view(patch),
});
const sessionRules: MachineSessionRules = {
  op: 'sessionRules',
  rev: 'sessions-2',
  rows: [
    {
      sessionId: 'one',
      assignment,
      inheritedPoint: { kind: 'default' },
      inheritedProfileId: 'worker',
    },
  ],
  spaces: [],
  controllers: [],
};
const asks = (...consequences: Consequence[]): ConfigReply => ({
  ok: false,
  error: 'needs_confirmation',
  message: 'Confirm',
  consequences,
});

function harness(patch: Partial<Parameters<typeof machineMcpApi>[0]> = {}) {
  const config = vi.fn<SettingsTarget['config']>();
  const onPolicy = vi.fn();
  const onSessionRules = vi.fn();
  const confirm = vi.fn(async (_: Consequence[]) => true);
  const permissions = vi.fn<PermissionCalls['permissions']>();
  const deps = {
    machine,
    config,
    getActivity: machineActivity(config),
    permissions,
    current: true,
    policy: policy(),
    onPolicy,
    onSessionRules,
    confirm,
    ...patch,
  };
  return { api: machineMcpApi(deps), config, permissions, onPolicy, onSessionRules, confirm };
}

it('saves roles and assignments on the machine, with the revision it read', async () => {
  const { api, config, onPolicy } = harness({ sessionRules });
  const next = policy('rules-2');
  config.mockResolvedValue({ ok: true, result: next });
  const token = api.portableToken ?? '';
  const point = { kind: 'peer', machineId: 'another-controller' } as const;
  await expect(api.saveAssignment(point, assignment, token)).resolves.toEqual({ ok: true });
  expect(config).toHaveBeenLastCalledWith({
    op: 'policy.set',
    baseRev: 'rules-1',
    edit: { kind: 'assignment', point, assignment },
    confirmed: [],
  });
  expect(onPolicy).toHaveBeenLastCalledWith(next);
  const profile = { ...BUILT_IN_PROFILES[0], id: 'p-role' as const, name: 'Role', builtIn: false };
  await api.saveProfile(profile, token);
  await api.deleteProfile('p-role', 'worker', token);
  expect(config.mock.calls.slice(1).map(([op]) => 'edit' in op && op.edit)).toEqual([
    { kind: 'profile', profile },
    { kind: 'delete-profile', profileId: 'p-role', replacement: 'worker' },
  ]);
});

it('takes back a permission, and tries a failed save again', async () => {
  const { api, config, onPolicy } = harness();
  config.mockResolvedValue({ ok: true, result: policy('rules-2') });
  await expect(api.revokeGrant('grant-1')).resolves.toBe(true);
  expect(config).toHaveBeenLastCalledWith({ op: 'grant.revoke', id: 'grant-1' });
  await expect(api.retryPolicy()).resolves.toEqual({ ok: true });
  expect(config).toHaveBeenLastCalledWith({ op: 'policy.retry', baseRev: 'rules-1' });
  expect(onPolicy).toHaveBeenCalledTimes(2);
  config.mockResolvedValue({ ok: false, error: 'not_found', message: 'Gone' });
  await expect(api.revokeGrant('grant-1')).resolves.toBe(false);
});

it('shows what is there now after a stale edit, and saves nothing', async () => {
  const { api, config, onPolicy } = harness();
  const current = policy('rules-9');
  config.mockResolvedValueOnce({ ok: false, error: 'stale', message: 'Changed', current });
  const saved = api.saveAssignment({ kind: 'default' }, assignment, 'rules-1');
  await expect(saved).resolves.toEqual({ ok: false, error: 'conflict' });
  expect(onPolicy).toHaveBeenCalledExactlyOnceWith(current);
  expect(config).toHaveBeenCalledOnce();
});

it('asks about each consequence once, and saves only after a yes', async () => {
  const { api, config, confirm } = harness();
  config
    .mockResolvedValueOnce(asks('agents_lose_access'))
    .mockResolvedValueOnce(asks('native_launch'))
    .mockResolvedValueOnce({ ok: true, result: policy('rules-2') });
  const save = () => api.saveAssignment({ kind: 'default' }, null, 'rules-1');
  await expect(save()).resolves.toEqual({ ok: true });
  expect(confirm.mock.calls).toEqual([[['agents_lose_access']], [['native_launch']]]);
  expect(config).toHaveBeenLastCalledWith(
    expect.objectContaining({ confirmed: ['agents_lose_access', 'native_launch'] }),
  );
  config.mockClear();
  confirm.mockResolvedValue(false);
  config.mockResolvedValueOnce(asks('agents_lose_access'));
  await expect(save()).resolves.toEqual({ ok: false, error: 'canceled' });
  expect(config).toHaveBeenCalledOnce();
});

it('does not ask about the way agents start when the review said it', async () => {
  const { api, config, confirm } = harness();
  config.mockResolvedValue({ ok: true, result: policy('rules-2') });
  const native = { ...assignment, profileId: 'lead' as const, applyNative: true };
  const edit = { kind: 'assignment', point: { kind: 'default' }, assignment: native } as const;
  const review = await api.reviewLocalPolicy(edit, 'rules-1');
  if (!review?.ok || !review.requiresNativeReview) throw new Error('Expected a native review');
  await api.saveAssignment(edit.point, native, 'rules-1', review.digest);
  expect(config).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ confirmed: ['native_launch'] }),
  );
  expect(confirm).not.toHaveBeenCalled();
});

it('keeps the last read rules read-only while the machine is away', async () => {
  const { api, config } = harness({ machine: { ...machine, state: 'down' }, sessionRules });
  expect(api.state?.policy).toMatchObject({ readOnly: true, profiles: [...BUILT_IN_PROFILES] });
  const refused = { ok: false, error: 'read-only' };
  await expect(api.saveAssignment({ kind: 'default' }, null, 'rules-1')).resolves.toEqual(refused);
  await expect(api.saveAssignment(session, null, 'sessions-2')).resolves.toEqual(refused);
  await expect(api.retryPolicy()).resolves.toEqual(refused);
  await expect(api.revokeGrant('grant-1')).resolves.toBe(false);
  expect(config).not.toHaveBeenCalled();
});

it('has nothing to show before the first read', () => {
  expect(harness({ policy: undefined }).api.state).toBeNull();
});

it('saves a session rule with its own revision and classifies a stale reply', async () => {
  const { api, config, onSessionRules } = harness({ sessionRules });
  config.mockResolvedValueOnce({
    ok: false,
    error: 'stale',
    message: 'Changed',
    current: sessionRules,
  });
  const token = api.state?.policy.editToken ?? '';
  await expect(api.saveAssignment(session, assignment, token)).resolves.toEqual({
    ok: false,
    error: 'conflict',
  });
  expect(config).toHaveBeenCalledExactlyOnceWith({
    op: 'sessionRules.set',
    sessionId: 'one',
    baseRev: 'sessions-2',
    assignment,
    confirmed: [],
  });
  expect(onSessionRules).toHaveBeenCalledExactlyOnceWith(sessionRules);
});

it('lists a session’s rule once, though both answers carry it', () => {
  const own = { point: session, assignment };
  const { api } = harness({ policy: policy('rules-1', { assignments: [own] }), sessionRules });
  expect(api.state?.policy.assignments).toEqual([own]);
});

it('reads only the selected Activity', async () => {
  const { api, config } = harness();
  const page = { rows: [], writable: true, next: null, error: null };
  config.mockResolvedValueOnce({ ok: true, result: { op: 'activity', page } });
  await expect(api.getActivity({ machineId: 'controller', limit: 120 })).resolves.toEqual(page);
  expect(config).toHaveBeenCalledExactlyOnceWith({
    op: 'activity.get',
    query: { machineId: 'controller', limit: 100 },
  });

  await expect(api.getActivityRow('row', 'date')).resolves.toBeNull();
});

it('labels a space from the selected machine’s session rules', () => {
  expect(machineSpaceName(machine.name, [{ projectId: 'shared', name: 'Work' }], 'shared')).toBe(
    'Work',
  );
  expect(machineSpaceName(machine.name, [], 'only-there')).toBe('a space on Laptop');
});

it('reviews an edit only against the revision it belongs to', async () => {
  const { api } = harness({ sessionRules });
  const both = JSON.stringify(['rules-1', 'sessions-2']);
  const role = { ...BUILT_IN_PROFILES[0], id: 'p-custom' as const, name: 'Custom', builtIn: false };
  const ok = { ok: true };
  const conflict = { ok: false, error: 'conflict' };
  expect(api.state?.policy.editToken).toBe(both);
  for (const edit of [
    { kind: 'assignment', point: { kind: 'default' }, assignment },
    { kind: 'assignment', point: { kind: 'peer', machineId: 'other' }, assignment },
    { kind: 'profile', profile: role },
  ] as const) {
    await expect(api.reviewLocalPolicy(edit, 'rules-1')).resolves.toMatchObject(ok);
    await expect(api.reviewLocalPolicy(edit, both)).resolves.toEqual(conflict);
  }
  const edit = { kind: 'assignment', point: session, assignment } as const;
  await expect(api.reviewLocalPolicy(edit, both)).resolves.toMatchObject(ok);
  const old = JSON.stringify(['rules-1', 'sessions-1']);
  await expect(api.reviewLocalPolicy(edit, old)).resolves.toEqual(conflict);
});

describe('a save whose answer was lost', () => {
  const lost: ConfigReply = { ok: false, error: 'no_answer', message: 'No answer' };
  const wanted = { ...assignment, profileId: 'lead' as const };
  const save = (api: ReturnType<typeof harness>['api']) =>
    api.saveAssignment({ kind: 'default' }, wanted, 'rules-1');
  const holding = (value: Assignment) =>
    policy('rules-2', { assignments: [{ point: { kind: 'default' }, assignment: value }] });

  it.each<[string, ConfigReply, unknown]>([
    ['it was saved', { ok: true, result: holding({ ...wanted }) }, { ok: true }],
    ['it was not', { ok: true, result: policy('rules-1') }, { ok: false, error: 'save-failed' }],
    [
      'somebody else saved something',
      { ok: true, result: holding(assignment) },
      { ok: false, error: 'no-answer' },
    ],
    ['the machine is still silent', lost, { ok: false, error: 'no-answer' }],
  ])('is read again, and %s', async (_, now, outcome) => {
    const { api, config, onPolicy } = harness();
    config.mockResolvedValueOnce(lost).mockResolvedValueOnce(now);
    await expect(save(api)).resolves.toEqual(outcome);
    expect(config.mock.calls.map(([{ op }]) => op)).toEqual(['policy.set', 'policy.get']);
    expect(onPolicy.mock.calls).toEqual(now.ok ? [[now.result]] : []);
  });

  it('finds a role, a deleted role and the rule of a session', async () => {
    const { api, config } = harness({ sessionRules });
    const role = { ...BUILT_IN_PROFILES[0], id: 'p-role' as const, name: 'Role', builtIn: false };
    const answers = (result: MachinePolicy | MachineSessionRules) =>
      config.mockResolvedValueOnce(lost).mockResolvedValueOnce({ ok: true, result });
    answers(policy('rules-2', { profiles: [...BUILT_IN_PROFILES, { ...role }] }));
    await expect(api.saveProfile(role, 'rules-1')).resolves.toEqual({ ok: true });
    answers(policy('rules-2'));
    await expect(api.deleteProfile('p-role', 'worker', 'rules-1')).resolves.toEqual({ ok: true });
    const [row] = sessionRules.rows;
    answers({ ...sessionRules, rev: 'sessions-3', rows: [{ ...row, assignment: wanted }] });
    const token = api.state?.policy.editToken ?? '';
    await expect(api.saveAssignment(session, wanted, token)).resolves.toEqual({ ok: true });
    expect(config).toHaveBeenLastCalledWith({ op: 'sessionRules.get' });
  });

  it('a connection that broke on the way is read again too', async () => {
    const { api, config } = harness();
    config
      .mockResolvedValueOnce({ ok: false, error: 'peer_unreachable', message: 'Gone' })
      .mockResolvedValueOnce({ ok: true, result: holding({ ...wanted }) });
    await expect(save(api)).resolves.toEqual({ ok: true });
  });

  it('a permission taken back is gone, or it is not known', async () => {
    const { api, config } = harness();
    config.mockResolvedValueOnce(lost).mockResolvedValueOnce({ ok: true, result: policy() });
    await expect(api.revokeGrant('grant-1')).resolves.toBe(true);
    config.mockResolvedValue(lost);
    await expect(api.revokeGrant('grant-1')).resolves.toBe(false);
  });
});

it('changes nothing while what it shows couldn’t be read again', async () => {
  const { api, config } = harness({ current: false, sessionRules });
  expect(api.state?.policy.readOnly).toBe(true);
  await expect(api.saveAssignment(session, null, 'sessions-2')).resolves.toEqual({
    ok: false,
    error: 'read-only',
  });
  await expect(api.revokeGrant('grant-1')).resolves.toBe(false);
  expect(config).not.toHaveBeenCalled();
});

describe('what only the machine itself can say', () => {
  const both = JSON.stringify(['rules-1', 'sessions-2']);
  const close = { tool: 'close_session', targetSessionId: 'two' } as const;
  const refused = (error: Extract<PermissionReply, { ok: false }>['error']): PermissionReply => ({
    ok: false,
    error,
    message: 'No',
  });

  it('checks a request there, with the draft and the revision of its rules', async () => {
    const { api, permissions } = harness({ sessionRules });
    const decision = { decision: 'ask' } as PolicyDecision;
    permissions.mockResolvedValueOnce({
      ok: true,
      result: { op: 'check', rev: 'rules-1', decision },
    });
    const draft = { point: session, assignment };
    await expect(api.previewPolicy('one', close, draft, both)).resolves.toEqual({
      ok: true,
      decision,
      editToken: both,
      runtime: 'unevaluated',
    });
    expect(permissions).toHaveBeenCalledExactlyOnceWith({
      op: 'check',
      baseRev: 'rules-1',
      sessionId: 'one',
      intent: close,
      draft,
    });
  });

  it('says why a request could not be checked, and nothing when nobody answered', async () => {
    const { api, permissions, config, onPolicy } = harness({ sessionRules });
    config.mockResolvedValue({ ok: true, result: policy('rules-2') });
    const check = () => api.previewPolicy('one', close, null, both);
    permissions.mockResolvedValueOnce(refused('stale'));
    await expect(check()).resolves.toEqual({ ok: false, error: 'conflict' });
    expect(onPolicy).toHaveBeenCalledExactlyOnceWith(policy('rules-2'));
    permissions.mockResolvedValueOnce(refused('not_found'));
    await expect(check()).resolves.toEqual({ ok: false, error: 'not-found' });
    permissions.mockResolvedValueOnce(refused('no_answer'));
    await expect(check()).resolves.toBeNull();
  });

  const change = { id: 'grant-1', revision: 3, expectedToken: both };
  it.each([
    ['extend', 'grant.extend'],
    ['renew', 'grant.renew'],
    ['revoke', 'grant.revokeWithUndo'],
  ] as const)('%ss a permission there', async (kind, op) => {
    const { api, permissions } = harness();
    permissions.mockResolvedValueOnce({
      ok: true,
      result: { op: 'grant', rev: 'rules-2', undoToken: kind === 'revoke' ? 'undo-1' : null },
    });
    await expect(api.grantLifecycle({ kind, ...change })).resolves.toEqual({
      ok: true,
      ...(kind === 'revoke' && { undoToken: 'undo-1' }),
    });
    expect(permissions).toHaveBeenCalledExactlyOnceWith({
      op,
      baseRev: 'rules-1',
      id: 'grant-1',
      revision: 3,
    });
  });

  it('undoes, and reads again when the rules had changed', async () => {
    const { api, permissions, config, onPolicy } = harness();
    permissions.mockResolvedValueOnce({
      ok: true,
      result: { op: 'grant', rev: 'rules-2', undoToken: null },
    });
    await expect(api.grantLifecycle({ kind: 'undo', token: 'undo-1' })).resolves.toEqual({
      ok: true,
    });
    expect(permissions).toHaveBeenLastCalledWith({ op: 'grant.undo', token: 'undo-1' });
    config.mockResolvedValue({ ok: true, result: policy('rules-3') });
    permissions.mockResolvedValueOnce(refused('stale'));
    await expect(api.grantLifecycle({ kind: 'extend', ...change })).resolves.toEqual({
      ok: false,
      error: 'conflict',
    });
    expect(onPolicy).toHaveBeenCalledExactlyOnceWith(policy('rules-3'));
  });

  const grant = (
    state: Grant['state'],
    lifecycleRevision: number,
  ): Grant & { expiring: boolean } => ({
    id: 'grant-1',
    who: { kind: 'session', sessionId: 'one' },
    tool: 'open_file',
    on: { kind: 'anywhere' },
    for: '1h',
    anchorSessionId: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    expiresAt: null,
    lastUsedAt: null,
    lifecycleRevision,
    expiring: false,
    state,
    endedAt: null,
    requestId: null,
  });
  it.each([
    ['extend', grant('active', 4), { ok: true }],
    ['extend', grant('active', 3), { ok: false, error: 'save-failed' }],
    ['revoke', grant('revoked', 4), { ok: true }],
    ['revoke', grant('active', 3), { ok: false, error: 'save-failed' }],
  ] as const)('finds out whether a lost %s happened', async (kind, now, outcome) => {
    const { api, permissions, config } = harness();
    permissions.mockResolvedValueOnce(refused('no_answer'));
    config.mockResolvedValue({ ok: true, result: policy('rules-2', { grants: [now] }) });
    await expect(api.grantLifecycle({ kind, ...change })).resolves.toEqual(outcome);
    expect(permissions).toHaveBeenCalledOnce();
  });

  it('allows one time, links a thread and clears a notice there', async () => {
    const { api, permissions } = harness();
    permissions.mockResolvedValueOnce({ ok: true, result: { op: 'allowedOnce', rev: 'rules-2' } });
    await expect(api.allowOnce?.('row', 'then')).resolves.toBe(true);
    permissions.mockResolvedValueOnce(refused('refused'));
    await expect(api.allowOnce?.('row', 'then')).resolves.toBe(false);
    const view = { status: 'unavailable' } as const;
    const thread = { op: 'codexThread', sessionId: 'one', generation: 2, view } as const;
    permissions.mockResolvedValue({ ok: true, result: thread });
    await expect(api.codexPostureQuery('one', 2)).resolves.toBe(view);
    await expect(api.linkCodexThread('one', 2, 'thread')).resolves.toBe(view);
    expect(permissions.mock.calls.slice(2).map(([op]) => op)).toEqual([
      { op: 'codexThread.get', sessionId: 'one', generation: 2 },
      { op: 'codexThread.link', sessionId: 'one', generation: 2, threadId: 'thread' },
    ]);
  });

  it('changes nothing while that machine is away', async () => {
    const { api, permissions } = harness({ machine: { ...machine, state: 'down' } });
    const readOnly = { ok: false, error: 'read-only' };
    await expect(api.grantLifecycle({ kind: 'renew', ...change })).resolves.toEqual(readOnly);
    await expect(api.grantLifecycle({ kind: 'undo', token: 'u' })).resolves.toEqual(readOnly);
    await expect(api.allowOnce?.('row', 'then')).resolves.toBe(false);
    expect(permissions).not.toHaveBeenCalled();
  });

  it('shows how its agents start', () => {
    const native = { atLaunch: null, next: { status: 'not-applicable' }, generation: 1 } as const;
    const { api } = harness({
      native: { op: 'native', rev: 'n', sessions: { one: native } },
    });
    expect(api.state).toMatchObject({ native: { one: native } });
  });
});

it('replays the draft on the selected machine using its portable revision', async () => {
  const { api, permissions } = harness({ sessionRules });
  const draft = { point: session, assignment };
  const token = api.state?.policy.editToken ?? '';
  const replay = {
    sampled: 3,
    changed: 2,
    skipped: { aggregate: 0, legacy: 0, incomplete: 0, remote: 0 },
    truncated: false,
    since: '2026-12-23T00:00:00.000Z',
  };
  permissions.mockResolvedValueOnce({
    ok: true,
    result: { op: 'replay', rev: 'rules-1', ...replay },
  });
  await expect(api.replayPolicy(draft, token)).resolves.toEqual({
    ok: true,
    editToken: token,
    ...replay,
  });
  expect(permissions).toHaveBeenCalledExactlyOnceWith({ op: 'replay', draft, baseRev: 'rules-1' });
});
