import { writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import type { Reach } from '../reach';
import { readFileChunk } from './read-file-chunk';

it.each([true, false])('sends a part only while its file may still be opened: %s', async (may) => {
  const file = path.join(testTempDir('chunk-'), 'a.txt');
  writeFileSync(file, 'text');
  const reach = { open: () => open(file), opens: async () => may } as unknown as Reach;
  const part = await readFileChunk(reach, { path: file, offset: 0 } as never);
  expect(part.ok).toBe(may);
  expect(JSON.stringify(part).includes(Buffer.from('text').toString('base64'))).toBe(may);
});
