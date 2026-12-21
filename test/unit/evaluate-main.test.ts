import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { evaluateMain, type PatchArguments } from '../e2e/main-process-patch.mjs';

function fixture() {
  const electron = { value: 3 };
  const context = createContext({ electron, process, setImmediate });
  const dispose = vi.fn();
  const jsonValue = vi.fn(async (value: string) => value);
  const evaluateHandle = vi.fn(async (callback: unknown, args: PatchArguments) => {
    context.args = args;
    const result = runInContext(`(${callback})(electron, args)`, context);
    expect(context.__conduitMainResults.has(result)).toBe(true);
    const value = await result;
    expect(typeof value).toBe('string');
    return { jsonValue: () => jsonValue(value), dispose };
  });
  return { evaluateHandle, dispose, jsonValue, context };
}

it('roots concurrent main evaluations until delivery and preserves non-JSON values', async () => {
  const app = fixture();
  const first = evaluateMain(
    app,
    async (electron: { value: number }, n: number) => ({
      sum: electron.value + n,
      missing: undefined,
      count: 5n,
      value: NaN,
    }),
    4,
  );
  const second = evaluateMain(app, () => undefined);
  expect(app.context.__conduitMainResults.size).toBe(2);
  expect(await first).toStrictEqual({ sum: 7, missing: undefined, count: 5n, value: NaN });
  expect(await second).toBeUndefined();
  expect(app.dispose).toHaveBeenCalledTimes(2);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(app.context.__conduitMainResults.size).toBe(0);
});

it('propagates the main exception without repeating the callback', async () => {
  const app = fixture();
  await expect(
    evaluateMain(app, () => {
      throw new Error('main failed');
    }),
  ).rejects.toThrow('main failed');
  expect(app.evaluateHandle).toHaveBeenCalledTimes(1);
  expect(app.dispose).not.toHaveBeenCalled();
});

it('disposes the handle even when reading the result fails', async () => {
  const app = fixture();
  app.jsonValue.mockRejectedValueOnce(new Error('read failed'));
  await expect(evaluateMain(app, () => 42)).rejects.toThrow('read failed');
  expect(app.dispose).toHaveBeenCalledTimes(1);
});
