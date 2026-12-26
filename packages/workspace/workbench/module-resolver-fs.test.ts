import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { silentPipe, withoutWaiting } from '../../../test/helpers/silent-pipe';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { CLOSURE_MAX_FILE_BYTES, hostFsShim } from './module-resolver-fs';

it.skipIf(process.platform === 'win32')('never waits for a pipe named like a config', async () => {
  const file = join(testTempDir('resolver-'), 'tsconfig.json');
  silentPipe(file);
  expect(await withoutWaiting(() => hostFsShim.readText(file))).toBeNull();
});

it('reads no config that is too large', () => {
  const file = join(testTempDir('resolver-'), 'package.json');
  writeFileSync(file, 'x'.repeat(CLOSURE_MAX_FILE_BYTES));
  expect(hostFsShim.readText(file)).toHaveLength(CLOSURE_MAX_FILE_BYTES);
  writeFileSync(file, 'x'.repeat(CLOSURE_MAX_FILE_BYTES + 1));
  expect(hostFsShim.readText(file)).toBeNull();
});
