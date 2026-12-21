import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { evaluateMain, type PatchArguments } from '../e2e/main-process-patch.mjs';

function fixture() {
  const electron = { value: 3 };
  const context = createContext({ electron, setImmediate });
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

it('roots concurrent main evaluations until delivery and preserves undefined', async () => {
  const app = fixture();
  const first = evaluateMain(
    app,
    async (electron: { value: number }, n: number) => ({
      sum: electron.value + n,
      missing: undefined,
      items: [null, undefined, [], { nested: true }],
    }),
    4,
  );
  const second = evaluateMain(app, () => undefined);
  expect(app.context.__conduitMainResults.size).toBe(2);
  expect(await first).toStrictEqual({
    sum: 7,
    missing: undefined,
    items: [null, undefined, [], { nested: true }],
  });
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

it.each([
  ['function', () => ({ nested: () => 1 })],
  ['Map', () => new Map()],
  ['Set', () => new Set()],
  ['BigInt', () => [5n]],
  ['Date', () => new Date()],
  ['NaN', () => NaN],
  ['Infinity', () => Infinity],
  [
    'cyclic object',
    () => {
      const value: unknown[] = [];
      value.push(value);
      return value;
    },
  ],
] as const)('rejects a %s instead of silently changing the result', async (type, callback) => {
  await expect(evaluateMain(fixture(), callback as () => unknown)).rejects.toThrow(type);
});

it('propagates rejected promises and releases the root', async () => {
  const app = fixture();
  await expect(
    evaluateMain(app, async () => {
      throw new Error('async failure');
    }),
  ).rejects.toThrow('async failure');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(app.context.__conduitMainResults.size).toBe(0);
});
