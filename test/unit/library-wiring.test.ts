import { afterEach, expect, it, vi } from 'vitest';
import { disposeHarnesses, harness } from '../../server/domain/testing/fakes';

afterEach(disposeHarnesses);

it('applies an assignment before the child spawns', async () => {
  const h = harness();
  const beforeStart = vi.fn(async () => {
    expect(h.runtime.spawns).toHaveLength(0);
  });
  const request = {
    callerSessionId: null,
    openedBy: { handle: 'lead', sessionId: 'lead-session' },
    home: h.home,
    label: undefined,
    focus: false,
    launch: { kind: 'agent', agentId: 'sh' } as const,
    closeWhenDone: false,
    beforeStart,
  };
  const result = await h.domain.domain.openSession(request);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.message);
  expect(beforeStart).toHaveBeenCalledWith(result.sessionId);
  expect(h.runtime.spawns).toHaveLength(1);
});

it('logs a failed assignment callback and still starts the created child', async () => {
  const h = harness();
  const beforeStart = vi.fn(async () => {
    throw new Error('Library link disconnected');
  });
  const result = await h.domain.domain.openSession({
    callerSessionId: null,
    openedBy: { handle: 'lead', sessionId: 'lead-session' },
    home: h.home,
    label: undefined,
    focus: false,
    launch: { kind: 'agent', agentId: 'sh' },
    closeWhenDone: false,
    beforeStart,
  });
  expect(result.ok).toBe(true);
  expect(h.logs).toContain('warn session MCP open pre-start callback failed');
  expect(h.runtime.spawns).toHaveLength(1);
});
