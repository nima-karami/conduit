/**
 * A missed navigation comes back from the worker with its type-check already done, inside a time
 * limit. Runs the real worker class on real TypeScript.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

// The module is a worker entry: it assigns `self.onmessage` as it loads.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self ??= globalThis;
});

import { ConduitTypeScriptWorker } from '../../webview/ts.worker';

const FILE = 'file:///p/a.ts';
const FUNCTIONS = Array.from({ length: 200 }, (_, i) => `export function f${i}() { return ${i}; }`);
const SOURCE = [
  "import { gone } from 'no-such-package';",
  'export const use = gone;',
  ...FUNCTIONS,
].join('\n');
const ON_ALIAS_USE = SOURCE.indexOf('gone;');
const ON_RESOLVED = SOURCE.indexOf('use');

const libs = () => ({ [FILE]: { content: SOURCE, version: 1 } });
const start = () =>
  new ConduitTypeScriptWorker(
    { getMirrorModels: () => [] },
    { compilerOptions: { noLib: true }, extraLibs: libs() },
  );
const unresolved = (diagnostics: { code: number }[] | null | undefined) =>
  (diagnostics ?? []).filter((d) => d.code === 2307 || d.code === 2792);

describe('a missed navigation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is type-checked before the worker takes the next message', async () => {
    const worker = start();
    let pushed = false;
    // A timer, like a posted message, is a task of its own: it runs only once the worker yields.
    const push = new Promise<void>((done) => {
      setTimeout(() => {
        pushed = true;
        void worker
          .updateExtraLibs({ ...libs(), 'file:///p/new.ts': { content: '', version: 1 } })
          .then(done);
      }, 0);
    });
    const answer = await worker.navigate('definition', FILE, ON_ALIAS_USE, 60_000);
    expect(pushed).toBe(false);
    expect(answer.entries).toEqual([expect.objectContaining({ kind: 'alias', fileName: FILE })]);
    expect(unresolved(answer.diagnostics)).toHaveLength(1);
    await push;
  });

  it('gives up on a type-check that outlasts its limit, and can still run the next one', async () => {
    const worker = start();
    // Builds the program first, so the clock below only runs for the type-check.
    await worker.navigate('definition', FILE, ON_ALIAS_USE, null);
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 100;
      return now;
    });
    expect((await worker.navigate('definition', FILE, ON_ALIAS_USE, 1500)).diagnostics).toBeNull();
    // Stopped at the limit rather than noticed after checking all 200 functions.
    expect(now).toBeLessThan(5000);
    clock.mockRestore();
    const next = await worker.navigate('definition', FILE, ON_ALIAS_USE, 60_000);
    expect(unresolved(next.diagnostics)).toHaveLength(1);
  });

  it('is type-checked only when the answer was a miss and the caller wants it', async () => {
    const worker = start();
    const found = await worker.navigate('definition', FILE, ON_RESOLVED, 60_000);
    expect(found.entries).toHaveLength(1);
    expect(found.diagnostics).toBeUndefined();
    const js = await worker.navigate('definition', FILE, ON_ALIAS_USE, null);
    expect(js.diagnostics).toBeUndefined();
  });
});
