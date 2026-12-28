import { setTimeout as wait } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { cloudTrace, currentTrace, ensureTrace, traceparent, withTrace } from './trace';

const ID = 'a'.repeat(32);

describe('trace', () => {
  it('gives the id to everything the work awaits, and keeps two apart', async () => {
    const seen = (id: string) =>
      withTrace(id, async () => {
        await wait(1);
        return currentTrace();
      });
    const other = 'b'.repeat(32);
    expect(await Promise.all([seen(ID), seen(other)])).toEqual([ID, other]);
    expect(currentTrace()).toBeUndefined();
  });

  it.each([
    ['nothing', undefined],
    ['all zeros', '0'.repeat(32)],
    ['too short', 'a'.repeat(31)],
    ['capitals', 'A'.repeat(32)],
    ['text', `${ID}\n`],
  ])('takes %s for no trace, also inside another', (_, id) => {
    withTrace(ID, () => expect(withTrace(id, currentTrace)).toBeUndefined());
  });

  it('is over for work that outlives it', async () => {
    let later: Promise<string | undefined> | undefined;
    await withTrace(ID, async () => {
      later = wait(5).then(currentTrace);
    });
    expect(await later).toBeUndefined();
    let after: Promise<string | undefined> | undefined;
    withTrace(ID, () => {
      after = wait(1).then(currentTrace);
    });
    expect(await after).toBeUndefined();
  });

  it('keeps the current trace, or starts one that ends with the work', async () => {
    expect(withTrace(ID, () => ensureTrace(currentTrace))).toBe(ID);
    const made = await ensureTrace(async () => currentTrace());
    expect(made).toMatch(/^[0-9a-f]{32}$/);
    expect(ensureTrace(currentTrace)).not.toBe(made);
    await expect(ensureTrace(() => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(currentTrace()).toBeUndefined();
  });

  it('writes the header of the current trace', () => {
    expect(traceparent()).toBeUndefined();
    expect(withTrace(ID, traceparent)).toMatch(new RegExp(`^00-${ID}-[0-9a-f]{16}-01$`));
  });
});

describe('a call to Conduit Cloud that fails', () => {
  const failed = (error: string) => async () => ({ ok: false, error });
  const aborted = (reason?: unknown) => AbortSignal.abort(reason);
  const timeout = new DOMException('late', 'TimeoutError');

  it('is no failure when Conduit gave it up, and hides no real one after it', async () => {
    const record = vi.fn();
    const { around } = cloudTrace(record);
    await around('GET a', failed('cloud_unreachable'), aborted());
    expect(record).not.toHaveBeenCalled();
    await around('GET a', failed('cloud_unreachable'), new AbortController().signal);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      'warn',
      expect.objectContaining({ route: 'GET a', result: 'cloud_unreachable' }),
    );
  });

  it.each([
    ['an answer that came', 'forbidden', aborted()],
    ['a wait that took too long', 'cloud_unreachable', aborted(timeout)],
    ['the same among several signals', 'cloud_unreachable', AbortSignal.any([aborted(timeout)])],
  ])('is recorded for %s', async (_, error, signal) => {
    const record = vi.fn();
    await cloudTrace(record).around('GET a', failed(error), signal);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      'warn',
      expect.objectContaining({ result: error }),
    );
  });
});
