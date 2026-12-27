import * as fs from 'node:fs';
import * as path from 'node:path';
import { writeFile } from '@conduit/workspace/file-service';
import { openResolved } from '@conduit/workspace/open-regular';
import { expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { fsCopy, fsMove } from './fs-dnd';
import { rename } from './fs-mutations';

// Simulated: a Windows drive without names answers EISDIR to whoever asks it for a real path. Only place.ts knows what
// to do then, so nothing else may ask. place.test.ts has what it answers there.
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const realpath = async () => {
    throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' });
  };
  return { ...real, realpath, default: { ...real, realpath } };
});

it('simulated: works with files on a drive without names', async () => {
  const project = fs.realpathSync.native(testTempDir('unnamed-'));
  const at = (name: string) => path.join(project, name);
  const io = { trash: async () => {}, direct: true };
  const done = { ok: true };
  fs.writeFileSync(at('a'), 'one');
  expect(await writeFile(at('a'), 'two', [project])).toMatchObject(done);
  const remote = { expected: null, stillAllowed: async () => true };
  expect(await writeFile(at('new'), 'text', [project], undefined, undefined, remote)).toMatchObject(
    done,
  );
  expect(await rename(at('a'), at('b'), [project], io)).toMatchObject(done);
  expect(await fsMove(at('b'), at('c'), [project], io)).toMatchObject(done);
  expect(await fsCopy(at('c'), at('d'), [project], io)).toMatchObject(done);
  const file = await openResolved(at('d'));
  expect(await file?.readFile('utf8')).toBe('two');
  await file?.close();
});
