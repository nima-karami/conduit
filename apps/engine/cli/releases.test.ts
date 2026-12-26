import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { installLock, launcherText, previousRelease } from './launcher';
import { cleanInstallStages, cleanRuntimes, collectReleases } from './releases';
import { switchEngine } from './switch';

it('keeps the active and rollback releases and leaves unrelated directories intact', async () => {
  const home = await mkdtemp(join(tmpdir(), 'releases-'));
  try {
    const [a, b, c, d] = [1, 2, 3, 4].map((n) => `1.0.${n}-${'a'.repeat(64)}-${'b'.repeat(16)}`);
    for (const key of [a, b, c, d, 'notes']) {
      const root = join(home, key);
      await mkdir(root);
      if (key !== d)
        for (const file of ['origin', 'install.js', 'conduit.js'])
          await writeFile(join(root, file), 'test');
    }
    await collectReleases(home, join(home, c), join(home, b));
    expect((await readdir(home)).sort()).toEqual([b, c, d, 'notes']);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it('recovers missing old releases and empty launchers, preserving foreign files', async () => {
  const home = await mkdtemp(join(tmpdir(), 'lost-'));
  try {
    const cmd = join(home, 'conduit');
    const key = `0.0.1-${'a'.repeat(64)}-${'b'.repeat(16)}`;
    for (const text of [launcherText(key, false), '']) {
      await writeFile(cmd, text);
      expect(await previousRelease(cmd, home, false)).toBeNull();
    }
    await writeFile(cmd, 'not ours');
    await expect(previousRelease(cmd, home, false)).rejects.toThrow(/move|rename/i);
  } finally {
    await rm(home, { recursive: true });
  }
});
it('scavenges interrupted installs and keeps live, previous, current and unrelated runtime files', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cleanup-'));
  try {
    const releases = join(home, 'releases');
    await mkdir(releases);
    const cmd = join(home, 'conduit');
    await mkdir(join(releases, '.install-Xy6Aa3'));
    await writeFile(`${cmd}.${randomUUID()}`, '');
    await writeFile(`${cmd}.other`, 'keep');
    await cleanInstallStages(releases, cmd);
    expect(await readdir(releases)).toEqual([]);
    expect((await readdir(home)).sort()).toEqual(['conduit.other', 'releases']);
    const root = join(home, 'runtime');
    for (const v of ['1.0.0', '1.0.1', '1.0.2', '1.0.3', '1.0.4', 'notes']) {
      await mkdir(join(root, v, 'server'), { recursive: true });
      await writeFile(join(root, v, 'server', 'supervise.js'), 'ok');
    }
    await cleanRuntimes(root, '1.0.4', '1.0.3', [join(root, '1.0.0', 'node'), join(root, '1.0.1')]);
    expect((await readdir(root)).sort()).toEqual(['1.0.0', '1.0.1', '1.0.3', '1.0.4', 'notes']);
  } finally {
    await rm(home, { recursive: true });
  }
});
it('distinguishes a broken lock database from contention and reports both switch failures', async () => {
  const home = await mkdtemp(join(tmpdir(), 'broken-'));
  try {
    await writeFile(join(home, '.conduit-lite-install.sqlite'), 'not a database');
    await expect(installLock(async () => {}, home)).rejects.toThrow(/database|lock file/i);
    const fail = async () => {
      throw Error('new failed');
    };
    await expect(
      switchEngine(fail, fail, async () => {
        throw Error('old failed');
      }),
    ).rejects.toThrow(/new failed.*old failed/);
  } finally {
    await rm(home, { recursive: true });
  }
});

it('discards damaged rollback targets and only cleans interrupted release backups', async () => {
  const home = await mkdtemp(join(tmpdir(), 'interrupted-'));
  try {
    const cmd = join(home, 'conduit');
    const key = `0.0.1-${'a'.repeat(64)}-${'b'.repeat(16)}`;
    const suffix = `.tmp-123-${randomUUID()}`;
    await writeFile(cmd, launcherText(key, false));
    await mkdir(join(home, key));
    await writeFile(join(home, key, 'origin'), 'invalid');
    await expect(previousRelease(cmd, home, false)).resolves.toBeNull();
    for (const name of [key + suffix, `notes${suffix}`, `${key}.tmp-notes`])
      await mkdir(join(home, name));
    await cleanInstallStages(home, cmd);
    expect(await readdir(home)).not.toContain(key + suffix);
    expect(await readdir(home)).toEqual(
      expect.arrayContaining([`notes${suffix}`, `${key}.tmp-notes`]),
    );
  } finally {
    await rm(home, { recursive: true });
  }
});
