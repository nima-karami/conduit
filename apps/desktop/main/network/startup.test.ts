import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createStartup, createStartupReporter } from './startup';

it('round trips a Linux login item in the chosen XDG directory, including reserved characters', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'startup-'));
  try {
    const login = createStartup({
      platform: 'linux',
      config: () => dir,
      executable: '/app path/Conduit %U "x"',
      app: { getLoginItemSettings: vi.fn(), setLoginItemSettings: vi.fn() },
    });
    expect(await login?.get()).toBe(false);
    await login?.set(true);
    expect(await login?.get()).toBe(true);
    const content = await readFile(join(dir, 'autostart', 'conduit.desktop'), 'utf8');
    expect(content).toContain('Exec="/app path/Conduit %%U ');
    expect(content.split('\n').filter((x) => x.startsWith('Exec='))).toHaveLength(1);
    await login?.set(false);
    expect(await login?.get()).toBe(false);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
it.each(['win32', 'darwin'] as const)('uses the system login setting on %s', async (platform) => {
  let openAtLogin = false;
  const app = {
    getLoginItemSettings: () => ({ openAtLogin }),
    setLoginItemSettings: (q: { openAtLogin: boolean }) => {
      openAtLogin = q.openAtLogin;
    },
  };
  // Windows throws for a folder it cannot resolve, and startup must not depend on one it never uses.
  const config = () => {
    throw Error("Failed to get 'appData' path");
  };
  const login = createStartup({ platform, config, executable: '', app });
  const report = vi.fn(async () => {});
  const notify = createStartupReporter(login, report);
  await notify();
  await notify(true);
  expect(report.mock.calls).toEqual([[false], [true]]);
});
it('reports null when unavailable and reports actual state after a denied change', async () => {
  const report = vi.fn(async () => {});
  await createStartupReporter(null, report)();
  await createStartupReporter(
    {
      get: async () => false,
      set: async () => {
        throw Error();
      },
    },
    report,
  )(true);
  expect(report.mock.calls).toEqual([[null], [false]]);
});
