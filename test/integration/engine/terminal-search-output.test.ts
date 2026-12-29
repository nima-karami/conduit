import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTerminalSearch } from '../../../apps/engine/workbench/find/find-terminals';

const dir = mkdtempSync(join(tmpdir(), 'terminal-search-'));
const entry = join(dir, 'terminal-lines-worker.js');
beforeAll(async () => {
  await build({
    entryPoints: ['apps/engine/workbench/find/terminal-lines-worker.ts'],
    outfile: entry,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent',
  });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ring = (data: string) => ({
  version: 1,
  segments: () => [{ data, geometry: { cols: 80, rows: 24 } }],
});

it('answers for a terminal beside one whose output asks for very large repeats', async () => {
  const search = createTerminalSearch({ entry, failed: () => {} });
  const large = ring('x\x1b[100000000b'.repeat(20));
  const plain = ring('needle');
  try {
    for (let n = 0; n < 2; n++) {
      const start = performance.now();
      const [, found] = await Promise.all([
        search.search('large', large, { term: 'needle' }),
        search.search('plain', plain, { term: 'needle' }),
      ]);
      expect(found?.matches.map((match) => match.text)).toEqual(['needle']);
      expect(performance.now() - start).toBeLessThan(3000);
    }
  } finally {
    search.close();
  }
}, 40_000);
