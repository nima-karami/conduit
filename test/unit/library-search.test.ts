import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { searchIndexes } from '../../src/library/search';
import { createSourceIndex } from '../../src/library/source-index';

test('ranks skill metadata, paths and content in order, with path ties and bounded snippets', async () => {
  // The store saves a source as its realpath, see docs/specs/archive/2026-12-11-library.md §3.
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'library-search-')));
  try {
    fs.mkdirSync(path.join(root, 'z-skill'));
    fs.writeFileSync(
      path.join(root, 'z-skill', 'SKILL.md'),
      '---\nname: Example\ndescription: A NEEDLE Skill\n---',
    );
    fs.writeFileSync(path.join(root, 'b-needle.md'), 'contains needle');
    fs.writeFileSync(path.join(root, 'a-needle.md'), 'contains needle');
    fs.writeFileSync(
      path.join(root, 'a-content.md'),
      `${'x'.repeat(350)} needle ${'x'.repeat(200)}`,
    );
    const source = {
      id: 's-12345678',
      name: 'Docs',
      kind: 'folder' as const,
      path: root,
      exclude: [],
    };
    const index = await createSourceIndex(source);
    index.status.capped = true;
    const result = await searchIndexes(
      [{ name: 'Notes', source, index }],
      { query: 'NEEDLE' },
      () => 0,
    );
    expect(result.partial).toBe(true);
    expect(result.hits.map(({ path, line }) => [path, line])).toEqual([
      ['Notes/Docs/z-skill/SKILL.md', undefined],
      ['Notes/Docs/a-needle.md', undefined],
      ['Notes/Docs/b-needle.md', undefined],
      ['Notes/Docs/a-content.md', 1],
    ]);
    expect(result.hits[3].snippet).toContain('needle');
    expect(result.hits.every(({ snippet }) => snippet.length <= 240)).toBe(true);
    index.status.capped = false;
    let clockReads = 0;
    const timed = await searchIndexes(
      [{ name: 'Notes', source, index }],
      { query: 'NEEDLE' },
      () => (++clockReads > 3 ? 5001 : 0),
    );
    expect(timed).toEqual({ hits: [result.hits[0]], partial: true });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
