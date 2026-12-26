import { describe, expect, it, vi } from 'vitest';
import { ServerCallError } from './engine/server-client';
import { answerOp } from './session-op-answer';

const failed = vi.fn();
async function answered(work: Promise<Parameters<Parameters<typeof answerOp>[1]>[0]>) {
  const reply = vi.fn();
  failed.mockClear();
  await answerOp(work, reply, failed);
  return reply.mock.calls.map(([answer]) => answer);
}

describe('answerOp', () => {
  it('passes on what the server said', async () => {
    expect(await answered(Promise.resolve({ ok: true }))).toEqual([{ ok: true }]);
    const refused = { ok: false, reason: 'invalid-name' } as const;
    expect(await answered(Promise.resolve(refused))).toEqual([refused]);
    expect(failed).not.toHaveBeenCalled();
  });

  it('refuses when the request never left', async () => {
    const error = new ServerCallError('disconnected', 'pipe detail');
    expect(await answered(Promise.reject(error))).toEqual([
      { ok: false, reason: 'server-unavailable' },
    ]);
    expect(failed).toHaveBeenCalledExactlyOnceWith(error);
  });

  it('refuses without the error’s words when the server failed', async () => {
    const error = new ServerCallError('unavailable', 'storage detail');
    expect(await answered(Promise.reject(error))).toEqual([{ ok: false }]);
  });

  it.each(['disconnected', 'timeout'] as const)(
    'gives no answer when it may have been carried out (%s)',
    async (kind) => {
      expect(await answered(Promise.reject(new ServerCallError(kind, '', true)))).toEqual([]);
      expect(failed).toHaveBeenCalledOnce();
    },
  );
});
