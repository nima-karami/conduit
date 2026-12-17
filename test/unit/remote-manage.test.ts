import { expect, it, vi } from 'vitest';
import { type AgentOpsPort, createAgentServe } from '../../server/network/agent-serve';
import type { AgentOp, LinkFrame } from '../../src/contracts/link-protocol';
import type { RemoteAgentReply } from '../../src/contracts/server-protocol';
import { createRemoteManage } from '../../webview/remote-manage';
import type { RemoteKey, RemoteSessionRow } from '../../webview/remote-sessions';

const key: RemoteKey = { machineId: 'b', sessionId: 'agent-1' };
const row: RemoteSessionRow = {
  key,
  id: 'remote:b:agent-1',
  machineName: 'Studio',
  machineState: 'up',
  parentId: null,
  session: {
    sessionId: key.sessionId,
    handle: null,
    label: 'Original',
    agent: 'sh',
    presence: 'idle',
    status: 'running',
    messaging: 'connected',
    messageable: true,
    notices: 'typed',
    home: '/work',
    roots: [],
    attention: { completions: 0, attentionReason: null },
    completions: 0,
    limit: null,
  },
};
const rename = { op: 'rename', sessionId: key.sessionId, name: 'Changed' } as const;
const renamed = { ok: true, result: { op: 'rename' } } as const;
const refusal = { ok: false, error: 'invalid_value', message: 'Bad name' } as const;

function fixture() {
  const request =
    vi.fn<(machineId: string, attempt: string, op: AgentOp) => Promise<RemoteAgentReply>>();
  const toast = vi.fn<(input: import('../../webview/toast-store').PushToastInput) => void>();
  const confirm =
    vi.fn<(state: import('../../webview/components/confirm-dialog').ConfirmState) => void>();
  let sequence = 0;
  const beforeRemove = vi.fn(async (_key: RemoteKey) => true);
  const onRemoved = vi.fn((_key: RemoteKey) => {});
  const manage = createRemoteManage({
    request,
    toast,
    confirm,
    newId: () => `attempt-${++sequence}`,
    beforeRemove,
    onRemoved,
    describe: () => ({ agent: 'Original', space: 'Work' }),
  });
  return { request, toast, confirm, manage, beforeRemove, onRemoved };
}

it('shows a name before the answer and retains it until the snapshot catches up', async () => {
  const { request, manage } = fixture();
  request.mockResolvedValue(renamed);
  const pending = manage.run(key, rename);
  expect(manage.overlay(row).session.label).toBe('Changed');
  await expect(pending).resolves.toBe(true);
  expect(manage.overlay(row).session.label).toBe('Changed');
  manage.reconcile([{ ...row, session: { ...row.session, label: 'Changed' } }]);
  expect(manage.overlay(row)).toBe(row);
});

it('reverts on refusal and retries with the same id against the actual serving operation', async () => {
  const { request, toast, manage } = fixture();
  const renameOnHost = vi
    .fn<AgentOpsPort['rename']>()
    .mockResolvedValueOnce({ ok: false, reason: 'invalid-name' })
    .mockResolvedValue({ ok: true });
  const reply = vi.fn<(machine: string, frame: Extract<LinkFrame, { t: 'agent.res' }>) => void>();
  const serve = createAgentServe({
    controller: () => true,
    drive: () => true,
    peerName: () => 'Local',
    domain: {
      get: () => ({ name: 'Original', status: 'running' }),
      rename: renameOnHost,
      setProject: async () => ({ ok: true }),
      relaunch: async () => ({ relaunched: [] }),
      create: async () => ({ sessionId: 'unused' }),
      start: async () => ({ ok: false, refusal: { reason: 'home-missing' } }),
      close: async () => ({ ok: true }),
    },
    spaces: { localOf: () => null },
    folders: async () => null,
    resolveFolder: async () => null,
    now: () => 0,
    send: reply,
    audit: { record: () => {} },
  });
  request.mockImplementation(async (_machine, id, op) => {
    await serve.request('controller', { t: 'agent.req', id, op });
    const frame = reply.mock.lastCall?.[1];
    if (!frame) throw new Error('Missing reply');
    return frame;
  });
  await expect(manage.run(key, rename)).resolves.toBe(false);
  expect(manage.overlay(row)).toBe(row);
  toast.mock.lastCall?.[0].action?.run();
  await vi.waitFor(() => expect(renameOnHost).toHaveBeenCalledTimes(2));
  expect(request.mock.calls.map((call) => call[1])).toEqual(['attempt-1', 'attempt-1']);
  expect(manage.overlay(row).session.label).toBe('Changed');
});

it('sends the exact confirmation keys, and rolls back silently when cancelled', async () => {
  const { request, confirm, toast, manage } = fixture();
  const move: Extract<AgentOp, { op: 'move' }> = {
    op: 'move',
    sessionId: key.sessionId,
    space: 'shared',
    confirm: { guests: [], rules: [] },
  };
  const needed: RemoteAgentReply = {
    ok: false,
    error: 'needs_confirmation',
    message: 'Confirm',
    confirm: {
      guests: ['Guest'],
      guestIds: ['guest-2'],
      rules: [{ key: 'rule-3', effect: 'allow_starts', tool: 'close_session' }],
    },
  };
  request.mockResolvedValueOnce(needed).mockResolvedValueOnce({ ok: true, result: { op: 'move' } });
  const pending = manage.run(key, move);
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  confirm.mock.lastCall?.[0].onConfirm();
  await expect(pending).resolves.toBe(true);
  expect(request.mock.lastCall?.slice(1)).toEqual([
    'attempt-1',
    { ...move, confirm: { guests: ['guest-2'], rules: ['rule-3'] } },
  ]);

  request.mockResolvedValueOnce(needed).mockResolvedValueOnce(refusal);
  const cancelled = manage.run(key, { ...move, space: null });
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  confirm.mock.lastCall?.[0].onCancel?.();
  await expect(cancelled).resolves.toBe(false);
  expect(toast).not.toHaveBeenCalled();
});

it('does not send a second operation while the first waits for a reply', async () => {
  const { request, manage } = fixture();
  let finish: (reply: RemoteAgentReply) => void = () => {};
  request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(renamed);
  const pending = manage.run(key, rename);
  await expect(manage.run(key, rename)).resolves.toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  finish(renamed);
  await expect(pending).resolves.toBe(true);
});

it('cancels a stopped close before it reaches the peer when the dirty-file prompt is dismissed', async () => {
  const { request, manage, beforeRemove, onRemoved } = fixture();
  beforeRemove.mockResolvedValue(false);
  request.mockResolvedValue({ ok: true, result: { op: 'remove' } });
  await expect(manage.run(key, { op: 'remove', sessionId: key.sessionId })).resolves.toBe(false);
  expect(beforeRemove).toHaveBeenCalledWith(key);
  expect(request).not.toHaveBeenCalled();
  expect(onRemoved).not.toHaveBeenCalled();
});

it('clears the remote pane and file tabs only after a stopped close is acknowledged', async () => {
  const { request, manage, beforeRemove, onRemoved } = fixture();
  let finish: (reply: RemoteAgentReply) => void = () => {};
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = manage.run(key, { op: 'remove', sessionId: key.sessionId });
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(beforeRemove).toHaveBeenCalledWith(key);
  expect(onRemoved).not.toHaveBeenCalled();
  finish({ ok: true, result: { op: 'remove' } });
  await expect(pending).resolves.toBe(true);
  expect(onRemoved).toHaveBeenCalledWith(key);
});
