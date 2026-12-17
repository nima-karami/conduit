import { expect, it, vi } from 'vitest';
import { type AgentOpsPort, createAgentServe } from '../../server/network/agent-serve';
import type { AuditEvent } from '../../server/network/audit-log';
import type { AgentOp, LinkFrame } from '../../src/contracts/link-protocol';

const start: Extract<AgentOp, { op: 'start' }> = {
  op: 'start',
  agentId: 'claude',
  folder: '/work',
  roots: ['/other'],
  name: 'Build',
  space: 'shared',
  brief: { kind: 'text', text: 'private brief' },
  confirm: { guests: [], rules: [] },
};
const success = {
  ok: true,
  target: { hcSession: 'hc', terminal: 'term' },
  generation: 1,
  spawned: true,
} as const;

function fixture() {
  let now = 0;
  const sessions = new Map([['existing', { name: 'Existing', status: 'stale' as const }]]);
  const ops = {
    get: vi.fn<AgentOpsPort['get']>((id) => sessions.get(id)),
    rename: vi.fn<AgentOpsPort['rename']>(async () => ({ ok: true })),
    setProject: vi.fn<AgentOpsPort['setProject']>(async () => ({ ok: true })),
    relaunch: vi.fn<AgentOpsPort['relaunch']>(async (ids) => ({ relaunched: ids })),
    create: vi.fn<AgentOpsPort['create']>(async () => ({ sessionId: 'new' })),
    start: vi.fn<AgentOpsPort['start']>(async () => success),
    close: vi.fn<AgentOpsPort['close']>(async () => ({ ok: true })),
  };
  const send = vi.fn<(peer: string, frame: LinkFrame) => void>();
  const record = vi.fn<(event: AuditEvent) => void>();
  const serve = createAgentServe({
    controller: (peer) => ['ssh-controller', 'other-controller', 'drive-off'].includes(peer),
    drive: (peer) => peer !== 'drive-off',
    peerName: () => 'Controller',
    domain: ops,
    spaces: { localOf: (id) => (id === 'shared' ? 'local' : null) },
    folders: async (path) =>
      path === '/missing'
        ? null
        : { path: path ?? '/home', parent: '/', names: [], truncated: false },
    resolveFolder: async (path) => (path === '/missing' ? null : path),
    send,
    audit: { record },
    now: () => now,
  });
  return {
    ops,
    send,
    record,
    advance: (n: number) => {
      now += n;
    },
    request: (op: AgentOp, id = 'attempt', peer = 'ssh-controller') =>
      serve.request(peer, { t: 'agent.req', op, id }),
    result: () => send.mock.lastCall?.[1],
  };
}

it.each(['guest', 'own-tls', 'dialed-ssh', 'drive-off'])(
  'refuses and audits %s before touching the domain',
  async (peer) => {
    const f = fixture();
    await f.request(start, 'id', peer);
    expect(f.ops.create).not.toHaveBeenCalled();
    expect(f.record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'agent.refused', peer }));
  },
);

it('returns the exact placement keys and retries without starting on refusal', async () => {
  const f = fixture();
  const rules = [{ key: 'rule-1', tool: 'close_session', effect: 'limit_stops' }] as const;
  f.ops.create.mockResolvedValueOnce({
    refusal: {
      reason: 'needs_confirmation',
      gains: [{ linkId: 'link-1', name: 'Guest' }],
      rules: [...rules],
    },
  });
  await f.request(start);
  expect(f.ops.start).not.toHaveBeenCalled();
  expect(f.result()).toMatchObject({
    ok: false,
    error: 'needs_confirmation',
    confirm: { guests: ['Guest'], guestIds: ['link-1'], rules },
  });
  const confirm = { guests: ['link-1'], rules: ['rule-1'] };
  await f.request({ ...start, confirm });
  expect(f.ops.create).toHaveBeenLastCalledWith(
    expect.objectContaining({
      projectId: 'local',
      placement: { focus: false },
      confirm,
    }),
  );
  expect(f.ops.start).toHaveBeenCalledOnce();
  expect(f.result()).toMatchObject({
    ok: true,
    result: { op: 'start', sessionId: 'new', droppedRoots: [] },
  });
  expect(f.record).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'agent.manage', target: 'Build', peerName: 'Controller' }),
  );
  expect(JSON.stringify(f.record.mock.calls)).not.toContain('private brief');
});

it.each([
  [{ ...start, space: 'unknown' }, 'space_missing'],
  [{ ...start, folder: '/missing' }, 'folder_missing'],
] as const)('refuses an unavailable space or folder before creating any row', async (op, error) => {
  const f = fixture();
  await f.request(op);
  expect(f.ops.create).not.toHaveBeenCalled();
  expect(f.result()).toMatchObject({ ok: false, error });
});

it('cleans up a failed launch and retries after a refusal', async () => {
  const f = fixture();
  f.ops.start.mockResolvedValueOnce({ ok: false, refusal: { reason: 'home-missing' } });
  await f.request(start);
  expect(f.ops.close).toHaveBeenCalledWith('new');
  expect(f.result()).toMatchObject({ ok: false, error: 'launch_failed' });
  await f.request(start);
  expect(f.ops.start).toHaveBeenCalledTimes(2);
});

it('keeps an unconfirmed launch and remembers its response', async () => {
  const f = fixture();
  f.ops.start.mockResolvedValueOnce({
    ok: false,
    refusal: { reason: 'spawn_unconfirmed', launchId: 'launch' },
  });
  await f.request(start);
  await f.request(start);
  expect(f.ops.start).toHaveBeenCalledOnce();
  expect(f.ops.close).not.toHaveBeenCalled();
  expect(f.result()).toMatchObject({ ok: false, error: 'launch_unconfirmed' });
});

it('joins in-progress work, then caches success for five minutes', async () => {
  const f = fixture();
  let complete: () => void = () => {};
  f.ops.start.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = () => resolve(success);
      }),
  );
  const first = f.request(start);
  const duplicate = f.request(start);
  await vi.waitFor(() => expect(f.ops.start).toHaveBeenCalledOnce());
  complete();
  await Promise.all([first, duplicate]);
  await f.request(start);
  expect(f.ops.create).toHaveBeenCalledOnce();
  expect(f.record).toHaveBeenCalledOnce();
  f.advance(300_000);
  await f.request(start);
  expect(f.ops.create).toHaveBeenCalledTimes(2);
});

it('refuses to remove a running session through the domain guard', async () => {
  const f = fixture();
  f.ops.close.mockResolvedValueOnce({
    ok: false,
    code: 'still_running',
    message: 'The session is running.',
  });
  await f.request({ op: 'remove', sessionId: 'existing' });
  expect(f.ops.close).toHaveBeenCalledWith('existing', true);
  expect(f.result()).toMatchObject({ ok: false, error: 'still_running' });
});

it('audits a refusal burst once per link per minute', async () => {
  const f = fixture();
  await Promise.all(
    Array.from({ length: 100 }, (_, index) => f.request(start, `attempt-${index}`, 'guest')),
  );
  expect(f.record).toHaveBeenCalledTimes(1);
  expect(f.ops.create).not.toHaveBeenCalled();
  await f.request(start, 'other', 'own-tls');
  expect(f.record).toHaveBeenCalledTimes(2);
  f.advance(59_999);
  await f.request(start, 'within-window', 'guest');
  expect(f.record).toHaveBeenCalledTimes(2);
  f.advance(1);
  await f.request(start, 'next-window', 'guest');
  expect(f.record).toHaveBeenCalledTimes(3);
});

it('uses separate launch attempts for separate machines with the same request id', async () => {
  const f = fixture();
  f.ops.create
    .mockResolvedValueOnce({ sessionId: 'one' })
    .mockResolvedValueOnce({ sessionId: 'two' });
  await f.request(start, 'same-attempt', 'ssh-controller');
  await f.request(start, 'same-attempt', 'other-controller');
  expect(f.ops.start.mock.calls).toEqual([['one'], ['two']]);
  expect(f.send.mock.calls).toMatchObject([
    ['ssh-controller', { ok: true, result: { sessionId: 'one' } }],
    ['other-controller', { ok: true, result: { sessionId: 'two' } }],
  ]);
});
