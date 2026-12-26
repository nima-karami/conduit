import { qualify } from '@conduit/workspace/contracts/machine-id';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToWebview, WebviewToHost } from '../workspace/protocol';
import type { ConfirmState } from './components/confirm-dialog';

type Reply = Extract<HostToWebview, { type: 'session:opResult' }> | null;
const pending: {
  send: (id: number) => WebviewToHost;
  types: readonly string[];
  timeoutMs: number;
  resolve: (r: Reply) => void;
}[] = [];

vi.mock('./host-request', () => ({
  requestHost: (send: (id: number) => WebviewToHost, types: readonly string[], timeoutMs: number) =>
    new Promise<Reply>((resolve) => pending.push({ send, types, timeoutMs, resolve })),
}));

type Announcer = typeof import('./project-announcer').projectAnnouncer;
let announcer: Announcer;

beforeEach(async () => {
  pending.length = 0;
  vi.resetModules();
  announcer = (await import('./project-announcer')).projectAnnouncer;
});

describe('projectAnnouncer — deletes', () => {
  it('announces a deletion only after the host confirms it', async () => {
    const cb = vi.fn();
    announcer.subscribe(cb);
    const done = announcer.deleteSpace('p1', 'Alpha');
    expect(pending[0].send(7)).toEqual({ type: 'project:delete', id: 'p1', requestId: 7 });
    expect(pending[0].types).toEqual(['session:opResult']);
    expect(announcer.getSnapshot()).toBe('');
    expect(cb).not.toHaveBeenCalled();

    pending[0].resolve({ type: 'session:opResult', requestId: 7, ok: true });
    await done;
    expect(announcer.getSnapshot()).toBe('Deleted Alpha');
    expect(cb).toHaveBeenCalledOnce();
  });

  it('says nothing when the delete reply times out', async () => {
    const done = announcer.deleteSpace('p1', 'Alpha');
    pending[0].resolve(null);
    await done;
    expect(announcer.getSnapshot()).toBe('');
  });

  it('unsubscribes and distinguishes a repeated announcement', async () => {
    const cb = vi.fn();
    const off = announcer.subscribe(cb);
    const first = announcer.deleteSpace('p1', 'Alpha');
    pending[0].resolve({ type: 'session:opResult', requestId: 7, ok: true });
    await first;
    off();

    const second = announcer.deleteSpace('p2', 'Alpha');
    pending[1].resolve({ type: 'session:opResult', requestId: 8, ok: true });
    await second;
    expect(announcer.getSnapshot()).toBe('Deleted Alpha\u200b');
    expect(cb).toHaveBeenCalledOnce();
  });
});

describe('projectAnnouncer — moves', () => {
  const settle = async (r: Reply) => {
    pending[0].resolve(r);
    await Promise.resolve();
    await Promise.resolve();
  };
  const TEXT = { session: 'api fix', target: 'RMB pipeline' };

  it('moveSession sends session:setProject {sessionId, projectId, requestId} awaiting session:opResult', () => {
    announcer.moveSession('s1', 'p-1', TEXT, vi.fn());
    expect(pending).toHaveLength(1);
    expect(pending[0].send(7)).toEqual({
      type: 'session:setProject',
      sessionId: 's1',
      projectId: 'p-1',
      confirmedGains: [],
      confirmedRules: [],
      requestId: 7,
    });
    expect(pending[0].types).toEqual(['session:opResult']);
    expect(pending[0].timeoutMs).toBe(10_000);
    announcer.moveSession('s1', null, TEXT, vi.fn());
    expect(pending[1].send(8)).toMatchObject({ projectId: null });
  });

  it('says who will see an agent of another machine', async () => {
    const confirm = vi.fn<(state: ConfirmState) => void>();
    announcer.moveSession(qualify(crypto.randomUUID(), 's1'), 'p-1', TEXT, confirm);
    await settle({
      type: 'session:opResult',
      requestId: 1,
      ok: false,
      reason: 'needs_confirmation',
      gains: [{ linkId: 'sam', name: 'Sam' }],
    });
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: 'Move to “RMB pipeline”?',
      viewers: { space: 'RMB pipeline', people: [{ id: 'sam', name: 'Sam' }] },
    });
  });

  it('waits for commit-time consent and asks again when the host reports a different set', async () => {
    const confirm = vi.fn<(state: ConfirmState) => void>();
    announcer.moveSession('s1', 'p-1', TEXT, confirm);
    expect(pending[0].send(1)).toMatchObject({ confirmedGains: [] });
    await settle({
      type: 'session:opResult',
      requestId: 1,
      ok: false,
      reason: 'needs_confirmation',
      gains: [{ linkId: 'link-sam', name: 'Sam' }],
    });
    expect(announcer.getSnapshot()).toBe('');
    expect(pending).toHaveLength(1);
    expect(confirm.mock.calls[0][0]).toMatchObject({
      message: '',
      viewers: { space: TEXT.target, people: [{ id: 'link-sam', name: 'Sam' }] },
    });
    confirm.mock.calls[0][0].onConfirm();
    expect(pending[1].send(2)).toMatchObject({ confirmedGains: ['link-sam'] });
    pending[1].resolve({
      type: 'session:opResult',
      requestId: 2,
      ok: false,
      reason: 'needs_confirmation',
      rules: [{ key: 'new-rule', tool: 'close_session', effect: 'limit_stops' }],
    });
    await Promise.resolve();
    expect(announcer.getSnapshot()).toBe('');
    expect(confirm.mock.calls[1][0].message).toBe(
      'A rule limiting close session will stop applying to api fix.',
    );
    confirm.mock.calls[1][0].onConfirm();
    expect(pending[2].send(3)).toMatchObject({ confirmedGains: [], confirmedRules: ['new-rule'] });
    pending[2].resolve({ type: 'session:opResult', requestId: 3, ok: true });
    await Promise.resolve();
    expect(announcer.getSnapshot()).toBe('Moved api fix to RMB pipeline');
  });

  it('ok reply → "Moved api fix to RMB pipeline"', async () => {
    const cb = vi.fn();
    announcer.subscribe(cb);
    announcer.moveSession('s1', 'p-1', TEXT, vi.fn());
    expect(announcer.getSnapshot()).toBe('');
    await settle({ type: 'session:opResult', requestId: 1, ok: true });
    expect(announcer.getSnapshot()).toBe('Moved api fix to RMB pipeline');
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('!ok → "Couldn\'t move api fix"', async () => {
    announcer.moveSession('s1', 'p-1', TEXT, vi.fn());
    await settle({ type: 'session:opResult', requestId: 1, ok: false, reason: 'unknown-session' });
    expect(announcer.getSnapshot()).toBe("Couldn't move api fix. The session is no longer open.");
  });

  it('announces why moves are paused when Links data cannot be read', async () => {
    announcer.moveSession('s1', 'p-1', TEXT, vi.fn());
    const message = "Links data couldn't be read, so moving sessions into spaces is paused.";
    await settle({ type: 'session:opResult', requestId: 1, ok: false, message });
    expect(announcer.getSnapshot()).toBe(message);
  });

  it('server-unavailable uses the shared banner retry message', async () => {
    announcer.moveSession('s1', 'p-1', TEXT, vi.fn());
    await settle({
      type: 'session:opResult',
      requestId: 1,
      ok: false,
      reason: 'server-unavailable',
    });
    expect(announcer.getSnapshot()).toBe(
      "Conduit's background service isn't running — Retry from the banner.",
    );
  });

  it('null (timeout) → no announcement', async () => {
    const cb = vi.fn();
    announcer.subscribe(cb);
    announcer.moveSession('s1', 'p-1', TEXT, vi.fn());
    await settle(null);
    expect(announcer.getSnapshot()).toBe('');
    expect(cb).not.toHaveBeenCalled();
  });
});
