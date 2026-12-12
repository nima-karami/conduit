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
