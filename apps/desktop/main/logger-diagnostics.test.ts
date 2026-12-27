import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => runtime.userData, isPackaged: true } }));

import { Logger } from './logger';

afterEach(() => {
  if (runtime.userData) fs.rmSync(runtime.userData, { recursive: true, force: true });
  runtime.userData = '';
  vi.unstubAllEnvs();
});

const INFO = {
  appVersion: '1',
  electron: '1',
  chrome: '1',
  node: '1',
  platform: 'linux',
  osRelease: '1',
};
const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

function profile(): string {
  vi.stubEnv('CONDUIT_E2E', '0');
  runtime.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'diagnostics-'));
  return runtime.userData;
}

function bundle(logger: Logger): { file: string; body: string } {
  const file = logger.buildDiagnostics(INFO);
  if (!file) throw new Error('diagnostics bundle was not written');
  return { file, body: fs.readFileSync(file, 'utf8') };
}

const line = (msg: string) => `${JSON.stringify({ ts: Date.now(), level: 'info', msg })}\n`;

describe('diagnostics server log', () => {
  it('includes a bounded recent server.log tail even with app logging off', () => {
    const userData = profile();
    fs.writeFileSync(
      path.join(userData, 'server.log'),
      `${line('old-server-line')}${Array.from({ length: 250 }, (_, i) => line(`server-${i}`)).join('')}`,
    );
    const { body } = bundle(new Logger('off'));
    expect(body).toContain('server.log');
    expect(body).toContain('server-249');
    expect(body).not.toContain('old-server-line');
    expect(body).not.toContain('"server-49"');
  });

  it('reads on into the rolled files when a log has just rolled', () => {
    const userData = profile();
    const logger = new Logger('info');
    const logs = logger.logsDir();
    fs.writeFileSync(path.join(logs, 'conduit-20261225T000000000Z-1.log'), line('app-before'));
    fs.writeFileSync(path.join(logs, 'conduit.log'), line('app-after'));
    fs.writeFileSync(path.join(userData, 'server-20261225T000000000Z-1.log'), line('srv-before'));
    const { body } = bundle(logger);
    expect(body).toMatch(/app-before[\s\S]*app-after[\s\S]*=== server\.log ===[\s\S]*srv-before/);
    expect(logger.readTail(10)).toContain('app-before');
  });

  it('hides secrets that older lines hold, and only the user can read the bundle', () => {
    const userData = profile();
    const secret = `ghp_${'a1B2c3D4'.repeat(5)}`;
    fs.writeFileSync(path.join(userData, 'server.log'), line(`cloned with ${secret}`));
    const logger = new Logger('info');
    fs.writeFileSync(path.join(logger.logsDir(), 'conduit.log'), line(`app saw ${secret}`));
    const { file, body } = bundle(logger);
    expect(body).not.toContain(secret);
    expect(body).toContain('cloned with [redacted]');
    expect(logger.readTail(10)).toContain('app saw [redacted]');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('brings old logs inside the limits at its first start and leaves every other file', () => {
    const userData = profile();
    const logs = path.join(userData, 'logs');
    fs.mkdirSync(logs);
    const age = (file: string, days: number) => {
      const at = new Date(Date.now() - days * DAY);
      fs.utimesSync(file, at, at);
    };
    for (let day = 1; day <= 31; day++) {
      const file = path.join(logs, `conduit-202611${String(day).padStart(2, '0')}.log`);
      fs.writeFileSync(file, Buffer.alloc(1.5 * MB, 'x'));
      age(file, 32 - day);
    }
    fs.writeFileSync(path.join(userData, 'server.log'), Buffer.alloc(6 * MB, 'x'));
    const others = [
      path.join(logs, 'conduit-diagnostics-1.txt'),
      path.join(logs, 'notes.log'),
      path.join(userData, 'sessions.json'),
      path.join(userData, 'server-notes.log'),
    ];
    for (const file of others) {
      fs.writeFileSync(file, 'keep');
      age(file, 100);
    }

    new Logger('info');

    const sizes = (dir: string, pattern: RegExp) =>
      fs
        .readdirSync(dir)
        .filter((name) => pattern.test(name))
        .map((name) => fs.statSync(path.join(dir, name)).size);
    const app = sizes(logs, /^conduit-\d{8}\.log$/);
    // 13 files of 1.5 MB are the most that fit in 20 MB.
    expect(app).toHaveLength(13);
    expect(fs.existsSync(path.join(logs, 'conduit-20261131.log'))).toBe(true);
    // The server's log is the server's to roll.
    expect(sizes(userData, /^server.*Z/)).toEqual([]);
    expect(fs.statSync(path.join(userData, 'server.log')).size).toBe(6 * MB);
    for (const file of others) expect(fs.readFileSync(file, 'utf8')).toBe('keep');
  });
});
