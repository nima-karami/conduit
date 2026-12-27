import { describe, expect, it, vi } from 'vitest';
import { localReach } from '../reach';
import { createSessionEdits, type SessionEditsDeps } from './session-edits';

function setup(via: 'client' | 'agent' = 'client') {
  const run = vi.fn(
    async (): Promise<{ ok: boolean; sessionId: string; reason?: string }> => ({
      ok: true,
      sessionId: 'a',
    }),
  );
  const emit = vi.fn();
  const part = createSessionEdits({
    run: run as unknown as SessionEditsDeps['run'],
    editSession: async () => ({ ok: true }),
    projectOfSpace: async () => null,
    who:
      via === 'agent'
        ? { person: 'p', device: 'd', via, session: 'a' }
        : { person: 'p', device: 'd', via },
    access: { decide: () => ({ ok: true, files: 'owner' }) },
    machine: () => 'b',
    emit,
  });
  return { part, run, emit };
}

const reach = localReach(() => []);

describe('session edits from another device', () => {
  it('restarts the selected generation and returns the scope result', async () => {
    const { part, run, emit } = setup();
    await part.post(
      {
        type: 'session:restart',
        sessionId: 'a',
        expectedGeneration: 7,
        requestId: 2,
      },
      reach,
    );
    expect(run).toHaveBeenCalledWith(
      'sessions.restart',
      { sessionId: 'a', expectedGeneration: 7 },
      expect.any(Function),
    );
    expect(emit).toHaveBeenCalledWith({
      type: 'agentScope:result',
      sessionId: 'a',
      requestId: 2,
      ok: true,
    });
  });
  it('does not start a new terminal when the requested generation is stale', async () => {
    const { part, run, emit } = setup();
    run.mockResolvedValueOnce({ ok: false, sessionId: 'a', reason: 'staleGeneration' });
    await part.post(
      { type: 'session:restart', sessionId: 'a', requestId: 3, expectedGeneration: 2 },
      reach,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({
      type: 'agentScope:result',
      sessionId: 'a',
      requestId: 3,
      ok: false,
      reason: 'staleGeneration',
    });
  });
  it('never restarts as an agent', async () => {
    const { part, run } = setup('agent');
    await expect(async () =>
      part.post({ type: 'session:restart', sessionId: 'a', requestId: 2 }, reach),
    ).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
  it('reparents both named sessions and replies', async () => {
    const { part, run, emit } = setup();
    await part.post(
      { type: 'session:reparent', sessionIds: ['a'], parentId: 'b', requestId: 2 },
      reach,
    );
    expect(run.mock.calls[0].slice(0, 2)).toEqual([
      'sessions.reparent',
      { sessionIds: ['a'], parentId: 'b' },
    ]);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session:opResult', requestId: 2, ok: true }),
    );
  });
  it('passes on when to move, and which agents someone must decide about', async () => {
    const { part, run, emit } = setup();
    const busy = { ok: false, reason: 'busy', busy: ['a'] };
    run.mockResolvedValueOnce(busy as never);
    const move = { type: 'session:reparent', sessionIds: ['a'], parentId: 'b' };
    await part.post({ ...move, requestId: 2 }, reach);
    expect(emit).toHaveBeenCalledWith({ type: 'session:opResult', requestId: 2, ...busy });
    await part.post({ ...move, when: 'finished', requestId: 3 }, reach);
    expect(run).toHaveBeenLastCalledWith(
      'sessions.reparent',
      { sessionIds: ['a'], parentId: 'b', when: 'finished' },
      undefined,
      expect.objectContaining({ person: 'p' }),
    );
    await part.post({ type: 'session:cancelMove', sessionIds: ['a'], requestId: 4 }, reach);
    expect(run.mock.lastCall?.slice(0, 2)).toEqual(['sessions.cancelMove', { sessionIds: ['a'] }]);
  });
});
