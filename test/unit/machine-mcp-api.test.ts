import { expect, it, vi } from 'vitest';
import { BUILT_IN_PROFILES } from '../../src/conduit-mcp/policy-profiles';
import type { ConfigReply } from '../../src/contracts/machine-config';
import { machineMcpApi, machineSpaceName } from '../../webview/machine-mcp-api';
import type { MachineRef, SettingsTarget } from '../../webview/settings-target';
import type { ConduitMcpApi } from '../../webview/use-conduit-mcp';

const machine: MachineRef = { machineId: 'm-00000001', name: 'Laptop', state: 'up' };
const assignment = { profileId: 'worker' as const, exceptions: [], onScreenOnly: false };

function harness() {
  const remoteEdit = vi.fn<ConduitMcpApi['remoteEdit']>().mockResolvedValue({ ok: true });
  const revokeGrant = vi.fn<ConduitMcpApi['revokeGrant']>().mockResolvedValue(true);
  const base = {
    state: null,
    remoteEdit,
    revokeGrant,
    remotePolicy: vi.fn<ConduitMcpApi['remotePolicy']>(),
  };
  const config = vi.fn<SettingsTarget['config']>();
  return { api: machineMcpApi(base, machine, config), remoteEdit, revokeGrant, config };
}

it('uses the selected machine for portable roles, assignments, and grant revocation', async () => {
  const { api, remoteEdit, revokeGrant, config } = harness();
  const profile = {
    id: 'p-role' as const,
    name: 'Role',
    builtIn: false,
    rules: BUILT_IN_PROFILES[0].rules,
  };
  await api.saveProfile(profile, 'portable');
  expect(remoteEdit).toHaveBeenLastCalledWith(
    machine.machineId,
    'portable',
    { kind: 'profile', profile },
    undefined,
  );
  for (const point of [
    { kind: 'default' },
    { kind: 'cli', cli: 'codex' },
    { kind: 'peer', machineId: 'another-controller' },
  ] as const) {
    await api.saveAssignment(point, assignment, 'portable');
    expect(remoteEdit).toHaveBeenLastCalledWith(
      machine.machineId,
      'portable',
      { kind: 'assignment', point, assignment },
      undefined,
    );
  }
  await api.revokeGrant('grant-1', 'wrong-machine');
  expect(revokeGrant).toHaveBeenCalledExactlyOnceWith('grant-1', machine.machineId);
  expect(config).not.toHaveBeenCalled();
});

it('saves a session rule over configuration and classifies a stale reply', async () => {
  const { api, remoteEdit, config } = harness();
  const stale: ConfigReply = { ok: false, error: 'stale', message: 'Changed' };
  config.mockResolvedValueOnce(stale);
  await expect(
    api.saveAssignment({ kind: 'session', sessionId: 'one' }, assignment, 'rules-rev'),
  ).resolves.toEqual({ ok: false, error: 'conflict' });
  expect(config).toHaveBeenCalledExactlyOnceWith({
    op: 'sessionRules.set',
    sessionId: 'one',
    baseRev: 'rules-rev',
    assignment,
    confirmed: [],
  });
  expect(remoteEdit).not.toHaveBeenCalled();
});

it('reads only the selected Activity and omits operations needing that machine’s own window', async () => {
  const { api, config } = harness();
  const page = { rows: [], writable: true, next: null, error: null };
  config.mockResolvedValueOnce({ ok: true, result: { op: 'activity', page } });
  await expect(api.getActivity({ machineId: 'controller', limit: 120 })).resolves.toEqual(page);
  expect(config).toHaveBeenCalledExactlyOnceWith({
    op: 'activity.get',
    query: { machineId: 'controller', limit: 100 },
  });
  await expect(
    api.previewPolicy(
      'session',
      { tool: 'close_session', targetSessionId: 'session' },
      null,
      'rev',
    ),
  ).resolves.toBeNull();
  await expect(
    api.replayPolicy({ point: { kind: 'default' }, assignment }, 'rev'),
  ).resolves.toBeNull();
  await expect(api.getActivityRow('row', 'date')).resolves.toBeNull();
  expect(api.allowOnce).toBeUndefined();
});

it('labels a space from the selected machine’s session rules', () => {
  expect(machineSpaceName(machine.name, [{ projectId: 'shared', name: 'Work' }], 'shared')).toBe(
    'Work',
  );
  expect(machineSpaceName(machine.name, [], 'only-there')).toBe('a space on Laptop');
});

function apiAfterSessionRulesChange() {
  const remotePolicy = {
    editToken: 'portable',
    profiles: [...BUILT_IN_PROFILES],
    assignments: [],
    sessions: {},
  };
  const base = {
    state: {
      policy: { machines: [{ machineId: machine.machineId, policy: remotePolicy }] },
      requests: { open: [], ended: [] },
    } as unknown as ConduitMcpApi['state'],
    remoteEdit: vi.fn<ConduitMcpApi['remoteEdit']>(),
    remotePolicy: vi.fn<ConduitMcpApi['remotePolicy']>(),
    revokeGrant: vi.fn<ConduitMcpApi['revokeGrant']>(),
  };
  return machineMcpApi(base, machine, vi.fn<SettingsTarget['config']>(), {
    op: 'sessionRules',
    rev: 'sessions-v2',
    rows: [],
    spaces: [],
    controllers: [],
  });
}

it('can review a portable rule with its own token after the session rules change', async () => {
  const api = apiAfterSessionRulesChange();
  expect(api.state?.policy.editToken).not.toBe('portable');
  await expect(
    api.reviewLocalPolicy(
      { kind: 'assignment', point: { kind: 'peer', machineId: 'other' }, assignment },
      'portable',
    ),
  ).resolves.toMatchObject({ ok: true });
  await expect(
    api.reviewLocalPolicy(
      { kind: 'assignment', point: { kind: 'peer', machineId: 'other' }, assignment },
      JSON.stringify(['portable', 'sessions-v2']),
    ),
  ).resolves.toEqual({ ok: false, error: 'conflict' });
});

it('rejects a stale session assignment review after the session rules change', async () => {
  const api = apiAfterSessionRulesChange();
  await expect(
    api.reviewLocalPolicy(
      { kind: 'assignment', point: { kind: 'session', sessionId: 'session' }, assignment },
      JSON.stringify(['portable', 'sessions-v1']),
    ),
  ).resolves.toEqual({ ok: false, error: 'conflict' });
});

it.each([
  { kind: 'assignment', point: { kind: 'default' }, assignment },
  { kind: 'assignment', point: { kind: 'cli', cli: 'codex' }, assignment },
  {
    kind: 'profile',
    profile: { ...BUILT_IN_PROFILES[0], id: 'p-custom', name: 'Custom', builtIn: false },
  },
] as const)('reviews a portable $kind edit after session rules change (%#)', async (edit) => {
  await expect(
    apiAfterSessionRulesChange().reviewLocalPolicy(edit, 'portable'),
  ).resolves.toMatchObject({
    ok: true,
  });
});
