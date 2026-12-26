import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

type Startup = { get(): Promise<boolean>; set(on: boolean): Promise<void> };
type Options = {
  platform: NodeJS.Platform;
  /** Read only for Linux: elsewhere Electron can fail to resolve the folder. */
  config: () => string;
  executable: string;
  app: {
    getLoginItemSettings(): { openAtLogin: boolean };
    setLoginItemSettings(options: { openAtLogin: boolean }): void;
  };
};
export function createStartup({ platform, config, executable, app }: Options): Startup | null {
  if (platform === 'win32' || platform === 'darwin')
    return {
      async get() {
        return app.getLoginItemSettings().openAtLogin;
      },
      async set(openAtLogin) {
        app.setLoginItemSettings({ openAtLogin });
      },
    };
  if (platform !== 'linux' || !executable.startsWith('/') || /[\r\n\0]/.test(executable))
    return null;
  const dir = join(config(), 'autostart');
  const file = join(dir, 'conduit.desktop');
  // XDG unescapes the string value before parsing Exec and expanding field codes.
  const quoted = executable
    .replaceAll('%', '%%')
    .replace(/["`$\\]/g, (c) => `\\${c}`)
    .replaceAll('\\', '\\\\');
  const data = `[Desktop Entry]\nType=Application\nName=Conduit\nExec="${quoted}"\nTerminal=false\n`;
  return {
    async get() {
      try {
        const text = await readFile(file, 'utf8');
        return (
          /^Exec=.+/m.test(text) &&
          !/^Hidden=true\s*$/m.test(text) &&
          !/^X-GNOME-Autostart-enabled=false\s*$/m.test(text)
        );
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
        throw error;
      }
    },
    async set(on) {
      if (!on) return rm(file, { force: true });
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, randomUUID());
      try {
        await writeFile(tmp, data, { mode: 0o600, flag: 'wx' });
        await rename(tmp, file);
      } finally {
        await rm(tmp, { force: true });
      }
    },
  };
}
export function createStartupReporter(
  login: Startup | null,
  report: (on: boolean | null) => Promise<unknown>,
) {
  let pending = Promise.resolve();
  return (on?: boolean) => {
    async function run() {
      if (login && typeof on === 'boolean') {
        try {
          await login.set(on);
        } catch {
          // A denied change must report what the system actually kept.
        }
      }
      await report(login ? await login.get().catch(() => null) : null);
    }
    pending = pending.then(run, run);
    return pending;
  };
}
