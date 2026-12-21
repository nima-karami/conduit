/**
 * Which navigations come back from the worker with a type-check, on the real worker class and real
 * TypeScript. Why it is one call: nav-failure.test.ts, "an index push that lands during the lookup".
 */

import { describe, expect, it, vi } from 'vitest';

// The module is a worker entry: it assigns `self.onmessage` as it loads.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self ??= globalThis;
});

import { ConduitTypeScriptWorker } from '../../webview/ts.worker';

const FILE = 'file:///p/a.ts';
const SOURCE = [
  "import { gone } from 'no-such-package';",
  'export const use = gone;',
  'export const list: Array<string> = [];',
].join('\n');
const ON_ALIAS_USE = SOURCE.indexOf('gone;');
const ON_DECLARED = SOURCE.indexOf('use');
const ON_LIB_TYPE = SOURCE.indexOf('Array');

const start = () =>
  new ConduitTypeScriptWorker(
    { getMirrorModels: () => [] },
    { compilerOptions: {}, extraLibs: { [FILE]: { content: SOURCE, version: 1 } } },
  );
const unresolved = (diagnostics: { code: number }[] | undefined) =>
  diagnostics?.filter((d) => d.code === 2307 || d.code === 2792);

describe('the type-check that comes with a navigation', () => {
  it('names the module behind a lone import alias', async () => {
    const answer = await start().navigate('definition', FILE, ON_ALIAS_USE, true);
    expect(answer.entries).toEqual([expect.objectContaining({ kind: 'alias', fileName: FILE })]);
    expect(unresolved(answer.diagnostics)).toHaveLength(1);
  });

  it('runs when every result is in a file the window holds no content for', async () => {
    const answer = await start().navigate('definition', FILE, ON_LIB_TYPE, true);
    expect(answer.entries?.length).toBeGreaterThan(0);
    expect(answer.entries?.every((e) => e.fileName !== FILE)).toBe(true);
    expect(unresolved(answer.diagnostics)).toHaveLength(1);
  });

  it('is skipped when there is somewhere to go, or the caller reads misses another way', async () => {
    const worker = start();
    const found = await worker.navigate('definition', FILE, ON_DECLARED, true);
    expect(found.entries).toHaveLength(1);
    expect(found.diagnostics).toBeUndefined();
    const js = await worker.navigate('definition', FILE, ON_ALIAS_USE, false);
    expect(js.diagnostics).toBeUndefined();
  });
});
