import { describe, expect, it, vi } from 'vitest';
import { createConfigServe } from '../../server/network/config-serve';
import { type ConfigOp, REMOTE_SETTINGS_KEYS } from '../../src/contracts/machine-config';
import { DEFAULT_SETTINGS } from '../../src/settings';

const values = Object.fromEntries(REMOTE_SETTINGS_KEYS.map((key) => [key, DEFAULT_SETTINGS[key]]));
const ops: ConfigOp[] = [
  { op: 'settings.get' },
  { op: 'settings.set', baseRev: 'start', patch: { conduitMcp: false }, confirmed: [] },
  { op: 'file.get', file: 'agents' },
  { op: 'file.set', file: 'agents', baseRev: 'start', text: 'private file text' },
  { op: 'launchers.get' },
  { op: 'launchers.rescan' },
  { op: 'launchers.remove', id: 'id' },
  { op: 'launchers.add', commandLine: 'private command', label: 'private label' },
  { op: 'setup.get' },
  { op: 'setup.plan', request: { action: 'setup' } },
  { op: 'setup.apply', planId: 'plan' },
  { op: 'sessionRules.get' },
  {
    op: 'sessionRules.set',
    baseRev: 'start',
    sessionId: 'session',
    assignment: null,
    confirmed: [],
  },
  { op: 'activity.get', query: {} },
];

function harness() {
  const send = vi.fn();
  const audit = vi.fn();
  const log = vi.fn();
  const applySetup = vi.fn(() => []);
  const settings = {
    remoteView: vi.fn(() => ({ rev: 'start', values: DEFAULT_SETTINGS })),
    setChecked: vi.fn(() => ({ ok: true as const, rev: 'next' })),
  };
  const files = {
    read: vi.fn(() => ({ ok: true as const, rev: 'start', text: 'private file text' })),
    write: vi.fn(() => ({ ok: true as const, rev: 'next' })),
  };
  const reloadAgents = vi.fn();
  const schedule = vi.fn((_callback: () => void, _delay: number) => () => {});
  const rules = {
    view: vi.fn<Parameters<typeof createConfigServe>[0]['rules']['view']>(() => ({
      op: 'sessionRules' as const,
      rev: 'start',
      spaces: [],
      controllers: [],
      rows: [
        {
          sessionId: 'session',
          assignment: null,
          inheritedPoint: { kind: 'default' as const },
          inheritedProfileId: 'worker' as const,
        },
      ],
    })),
    review: vi.fn<NonNullable<Parameters<typeof createConfigServe>[0]['rules']['review']>>(() => ({
      ok: true,
      requiresNativeReview: false,
    })),
    saveAssignment: vi.fn(() => ({ ok: true as const })),
  };
  const home = { path: '/home/test', prefix: '~' as const };
  const serve = createConfigServe({
    controller: (id) =>
      id === 'owner' || id === 'another-owner'
        ? { name: id === 'owner' ? 'Laptop' : 'Desktop' }
        : null,
    controllers: () => ['owner'],
    settings,
    files,
    reloadAgents,
    launchers: {
      list: vi.fn(() => ({ launchers: [], agents: [] })),
      rescan: vi.fn(),
      addCustom: vi.fn(() => ({ ok: true as const, id: 'new' })),
      removeCustom: vi.fn(() => true),
    },
    setup: {
      status: () => ({ home, clis: [], attention: [] }),
      plan: () => ({ id: 'plan', home, permissions: [], entries: [] }),
      apply: applySetup,
    },
    rules,
    activity: vi.fn(() => ({ rows: [], next: null, writable: true, error: null })),
    send,
    audit,
    log,
    setTimer: schedule,
  });
  const request = (op: ConfigOp, machineId = 'owner') =>
    serve.request(machineId, { t: 'config.req', id: 'request', op }, 'accepted');
  return {
    serve,
    send,
    audit,
    log,
    settings,
    files,
    reloadAgents,
    schedule,
    request,
    rules,
    applySetup,
  };
}

describe('serving linked-machine configuration', () => {
  it.each(['guest', 'tls', 'dialed', 'revoked'])(
    'refuses every operation from a %s link',
    async (machineId) => {
      const h = harness();
      for (const op of ops) {
        await h.request(op, machineId);
        expect(h.send).toHaveBeenLastCalledWith(
          machineId,
          expect.objectContaining({ error: 'refused' }),
        );
      }
      expect(h.audit).toHaveBeenCalledTimes(1);
      expect(h.audit).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'config.refused', peer: machineId }),
      );
      expect(h.settings.remoteView).not.toHaveBeenCalled();
      expect(h.files.read).not.toHaveBeenCalled();
      expect(h.schedule).not.toHaveBeenCalled();
    },
  );

  it('serves every operation while Conduit MCP is off', async () => {
    const h = harness();
    h.settings.remoteView.mockReturnValue({
      rev: 'start',
      values: { ...DEFAULT_SETTINGS, conduitMcp: false },
    });
    for (const op of ops) {
      await h.request(op);
      expect(h.send, op.op).toHaveBeenLastCalledWith(
        'owner',
        expect.objectContaining({ ok: true }),
      );
    }
  });

  it('requires confirmation before turning off agent access', async () => {
    const h = harness();
    await h.request({
      op: 'settings.set',
      baseRev: 'start',
      patch: { conduitMcp: false },
      confirmed: [],
    });
    expect(h.settings.setChecked).not.toHaveBeenCalled();
    expect(h.send).toHaveBeenLastCalledWith(
      'owner',
      expect.objectContaining({
        error: 'needs_confirmation',
        consequences: ['agents_lose_access'],
      }),
    );
    await h.request({
      op: 'settings.set',
      baseRev: 'start',
      patch: { conduitMcp: false },
      confirmed: ['agents_lose_access'],
    });
    expect(h.settings.setChecked).toHaveBeenCalledTimes(1);
  });

  it('reviews native changes only for sessions on this server', async () => {
    const h = harness();
    h.rules.view.mockReturnValue({
      op: 'sessionRules',
      rev: 'start',
      spaces: [],
      controllers: [],
      rows: [
        {
          sessionId: 'local',
          assignment: null,
          inheritedPoint: { kind: 'default' },
          inheritedProfileId: 'observer',
        },
      ],
    });
    h.rules.review.mockReturnValue({ ok: true, requiresNativeReview: true, digest: 'review' });
    h.rules.saveAssignment.mockReturnValue({ ok: true });
    const op = {
      op: 'sessionRules.set',
      baseRev: 'start',
      sessionId: 'local',
      assignment: { profileId: 'lead', exceptions: [], onScreenOnly: false, applyNative: true },
    } as const;
    const edit = { ...op, assignment: { ...op.assignment, exceptions: [] } };
    await h.request({ ...edit, sessionId: 'foreign', confirmed: ['native_launch'] });
    expect(h.send).toHaveBeenLastCalledWith(
      'owner',
      expect.objectContaining({ error: 'not_found' }),
    );
    expect(h.rules.review).not.toHaveBeenCalled();
    await h.request({ ...edit, confirmed: ['agents_lose_access'] });
    expect(h.send).toHaveBeenLastCalledWith(
      'owner',
      expect.objectContaining({
        error: 'needs_confirmation',
        consequences: ['native_launch'],
      }),
    );
    expect(h.rules.saveAssignment).not.toHaveBeenCalled();
    await h.request({ ...edit, confirmed: ['native_launch'] });
    expect(h.rules.saveAssignment).toHaveBeenCalledExactlyOnceWith(
      { kind: 'session', sessionId: 'local' },
      edit.assignment,
      'start',
      'review',
    );
    h.rules.review.mockReturnValue({
      ok: true,
      requiresNativeReview: true,
      digest: 'remove',
      activatesNative: false,
    });
    await h.request({ ...edit, assignment: null, confirmed: [] });
    expect(h.rules.saveAssignment).toHaveBeenLastCalledWith(
      { kind: 'session', sessionId: 'local' },
      null,
      'start',
      'remove',
    );
  });

  it('returns current settings on stale replies and audits only successful changes', async () => {
    const h = harness();
    await h.request({
      op: 'settings.set',
      baseRev: 'old',
      patch: { trackCwd: false },
      confirmed: [],
    });
    expect(h.send).toHaveBeenLastCalledWith(
      'owner',
      expect.objectContaining({
        error: 'stale',
        current: { op: 'settings', rev: 'start', values },
      }),
    );
    expect(h.audit).not.toHaveBeenCalled();
    await h.request({
      op: 'file.set',
      baseRev: 'start',
      file: 'agents',
      text: 'private file text',
    });
    expect(h.reloadAgents).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith({
      kind: 'config.set',
      peer: 'owner',
      peerName: 'Laptop',
      target: 'agents.json',
    });
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain('private');
  });

  it('refuses stale session-rule edits at the serving layer before planning the write', async () => {
    const h = harness();
    await h.request({
      op: 'sessionRules.set',
      baseRev: 'old',
      sessionId: 'session',
      assignment: null,
      confirmed: [],
    });
    expect(h.send).toHaveBeenLastCalledWith(
      'owner',
      expect.objectContaining({
        error: 'stale',
        current: expect.objectContaining({ op: 'sessionRules', rev: 'start' }),
      }),
    );
    expect(h.rules.review).not.toHaveBeenCalled();
    expect(h.rules.saveAssignment).not.toHaveBeenCalled();
  });

  it('binds a setup plan to the link that requested it', async () => {
    const h = harness();
    await h.request({ op: 'setup.plan', request: { action: 'setup' } });
    await h.request({ op: 'setup.apply', planId: 'plan' }, 'another-owner');
    expect(h.send).toHaveBeenLastCalledWith(
      'another-owner',
      expect.objectContaining({ error: 'not_found' }),
    );
    expect(h.applySetup).not.toHaveBeenCalled();
    await h.request({ op: 'setup.apply', planId: 'plan' }, 'owner');
    expect(h.applySetup).toHaveBeenCalledExactlyOnceWith('plan');
  });

  it('logs a failing revision port and still sends revisions from the remaining ports', () => {
    const h = harness();
    h.settings.remoteView.mockImplementationOnce(() => {
      throw new Error('private data');
    });
    h.serve.changed('settings');
    h.serve.changed('agents');
    expect(() => h.schedule.mock.calls[0]?.[0]()).not.toThrow();
    expect(h.log).toHaveBeenCalledExactlyOnceWith('settings');
    expect(h.send).toHaveBeenCalledExactlyOnceWith('owner', {
      t: 'config.changed',
      revs: { agents: 'start' },
    });
  });

  it('batches dirty revisions into one notification to eligible controllers', () => {
    const h = harness();
    h.serve.changed('settings');
    h.serve.changed('agents');
    h.serve.changed('settings');
    expect(h.schedule).toHaveBeenCalledTimes(1);
    expect(h.schedule.mock.calls[0]?.[1]).toBe(250);
    h.schedule.mock.calls[0]?.[0]();
    expect(h.send).toHaveBeenCalledExactlyOnceWith('owner', {
      t: 'config.changed',
      revs: { settings: 'start', agents: 'start' },
    });
  });
});
