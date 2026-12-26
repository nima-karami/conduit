import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { permitted } from './scope';

it('follows a link before it says that a file is in a folder of the session', () => {
  const root = testTempDir('scope-');
  const outside = testTempDir('outside-');
  mkdirSync(join(root, 'inside'));
  symlinkSync(outside, join(root, 'out'), 'junction');
  symlinkSync(join(root, 'inside'), join(root, 'in'), 'junction');
  const scope = (owner: boolean) => ({ owner, roots: () => [root], allow: () => true, emit() {} });
  expect(permitted(scope(false), join(root, 'in', 'file'))).toBe(true);
  expect(permitted(scope(false), join(root, 'out', 'file'))).toBe(false);
  expect(permitted(scope(true), join(root, 'out', 'file'))).toBe(true);
});
