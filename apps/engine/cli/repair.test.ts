import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CURRENT_SHIM_GENERATION,
  publishDirectory,
  sealDirectory,
  shimDirName,
} from '@conduit/runtime/runtime-dir/prepare';
import { HC_PINNED_VERSION } from '@conduit/workspace/contracts/hc';
import { coreStartCwd } from '@conduit/workspace/instance-names';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { version } from '../../../package.json';
import { checkProfile } from './engine';
import { launcherText, originKey, previousRelease } from './launcher';
import { checkRollback, RepairRequired } from './switch';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lite-repair-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

it('uses the verified profile runtime when a notice is damaged, but refuses a broken runtime or origin', async () => {
  const origin = 'https://example.test';
  const key = `${version}-${'a'.repeat(64)}-${originKey(origin)}`;
  const release = join(home, key),
    command = join(home, 'conduit');
  const previous = () => previousRelease(command, home, false, home);
  await writeFile(command, launcherText(key, false));
  await mkdir(release);
  const notice = join(release, 'THIRD_PARTY_NOTICES.txt');
  await writeFile(join(release, 'origin'), origin);
  await writeFile(notice, 'text');
  await sealDirectory(release);
  await writeFile(notice, '');
  const runtime = join(home, 'runtime');
  for (const dir of [
    join(runtime, version),
    coreStartCwd(runtime, HC_PINNED_VERSION),
    join(runtime, shimDirName(CURRENT_SHIM_GENERATION)),
  ]) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'binary'), 'installed');
    await sealDirectory(dir);
  }
  const live = { serverVersion: version, cloudOrigin: origin };
  const old = await previous();
  expect(old).toEqual({ dir: release, version, origin, complete: false });
  checkRollback(true, old, live);
  expect(() => checkRollback(true, old, { ...live, serverVersion: '0.0.1' })).toThrow(
    RepairRequired,
  );
  await writeFile(join(release, 'origin'), 'https://other.test');
  expect(await previous()).toBeNull();
  await writeFile(join(release, 'origin'), origin);
  await writeFile(join(runtime, version, 'binary'), '');
  expect(await previous()).toBeNull();
  expect(() => checkRollback(true, null, live)).toThrow(/repair Conduit/);
  checkRollback(false, null, live);
});

it('only an installer with no answering engine may repair a malformed endpoint hint', async () => {
  await writeFile(join(home, 'server-version'), '{');
  await expect(checkProfile(home)).rejects.toThrow(/server-version/);
  await expect(checkProfile(home, version, 'install', true)).rejects.toThrow(/server-version/);
  await expect(checkProfile(home, version, 'install', false)).resolves.toBe(false);
});

it('restores the old folder if publishing the replacement fails', async () => {
  const target = join(home, 'installed');
  await mkdir(target);
  await writeFile(join(target, 'keep'), 'original');
  await expect(publishDirectory(join(home, 'missing'), target)).rejects.toThrow();
  expect(await readFile(join(target, 'keep'), 'utf8')).toBe('original');
});
