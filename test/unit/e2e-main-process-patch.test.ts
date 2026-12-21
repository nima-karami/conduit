import { createContext, runInContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { patchMain } from '../e2e/main-process-patch.mjs';

it('roots the main-process acknowledgement without retrying the patch', async () => {
  const electron = { patches: [] as string[] };
  const context = createContext({ electron, process, setImmediate, args: undefined });
  const dispose = vi.fn();
  const evaluate = vi.fn((patch: (target: typeof electron, arg: string) => void, arg: string) => {
    patch(electron, arg);
    throw new Error('Resulting promise was garbage collected.');
  });
  const evaluateHandle = vi.fn(async (callback: (...args: never[]) => unknown, args: unknown) => {
    context.args = args;
    const result = runInContext(`(${callback})(electron, args)`, context);
    expect(context.__conduitMainResults.has(result)).toBe(true);
    expect(typeof result?.then).toBe('function');
    const value = await result;
    return { jsonValue: async () => value, dispose };
  });
  const app = { evaluate, evaluateHandle };
  await patchMain(
    app,
    ({ patches }: typeof electron, label: string) => {
      patches.push(label);
    },
    'one',
  );
  expect(electron.patches).toEqual(['one']);
  expect(evaluate).not.toHaveBeenCalled();
  expect(evaluateHandle).toHaveBeenCalledTimes(1);
  expect(dispose).toHaveBeenCalledTimes(1);
});
