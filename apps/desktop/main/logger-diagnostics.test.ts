import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => runtime.userData, getVersion: () => '9.8.7', isPackaged: true },
}));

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

const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => Date.now() - hours * HOUR;
/** A line as versions up to 0.84 wrote it. */
const line = (msg: string, hours = 0) =>
  `${JSON.stringify({ ts: ago(hours), level: 'info', msg })}\n`;
const iso = (at: number) => new Date(at).toISOString();
const failed = (at: number, more: object = {}) =>
  `${JSON.stringify({
    time: iso(at),
    severity: 'ERROR',
    event: 'pty.spawn_failed',
    message: 'spawn failed',
    error: { type: 'Error', code: 'ENOENT', frames: [], group: '0badcafe' },
    ...more,
  })}\n`;
/** What the bundle holds under one heading. */
const section = (body: string, name: string) =>
  body.split(`\n=== ${name} ===\n`)[1]?.split('\n\n=== ')[0].trimEnd() ?? '';
const ERRORS = 'errors, last 24 hours';

describe('the app’s records', () => {
  it('writes one record shape, naming the app, its version and this run', () => {
    profile();
    const read = (logger: Logger) =>
      fs
        .readFileSync(path.join(logger.logsDir(), 'conduit.log'), 'utf8')
        .trim()
        .split('\n')
        .map((text) => JSON.parse(text));
    const first = new Logger('info');
    first.info('app', 'ready', { e2e: false });
    new Logger('info').info('app', 'ready');
    const [a, b] = read(first);
    expect(a).toMatchObject({
      severity: 'INFO',
      event: 'app.ready',
      service: 'conduit-app',
      version: '9.8.7',
      attributes: { e2e: false },
    });
    expect(a.instance).not.toBe(b.instance);
  });

  it.each([
    ['error', 1],
    ['off', 0],
  ] as const)('writes a crash with logging %s: %i records', (level, records) => {
    profile();
    const logger = new Logger(level);
    logger.write({ ts: Date.now(), level: 'fatal', scope: 'process', msg: 'uncaught error' });
    const file = path.join(logger.logsDir(), 'conduit.log');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    expect(text.split('\n').filter(Boolean)).toHaveLength(records);
  });

  it.each([
    ['info', 11],
    ['off', 10],
  ] as const)('writes open counts at a stop with logging %s: %i records', (level, records) => {
    profile();
    const logger = new Logger('info');
    for (let i = 0; i < 12; i++) logger.error('app', 'failed', { error: new Error('x') });
    logger.setLevel(level);
    logger.close();
    const text = fs.readFileSync(path.join(logger.logsDir(), 'conduit.log'), 'utf8');
    expect(text.trim().split('\n')).toHaveLength(records);
  });
});

describe('diagnostics server log', () => {
  it('includes the server’s last 24 hours even with app logging off', () => {
    const userData = profile();
    fs.writeFileSync(
      path.join(userData, 'server.log'),
      `${line('old-server-line', 25)}${Array.from({ length: 250 }, (_, i) => line(`server-${i}`)).join('')}`,
    );
    const { body } = bundle(new Logger('off'));
    expect(section(body, 'conduit.log')).toContain('logging is off');
    expect(section(body, 'server.log')).toContain('"server-0"');
    expect(section(body, 'server.log')).toContain('"server-249"');
    expect(body).not.toContain('old-server-line');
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

describe('diagnostics, what went wrong', () => {
  it('starts with errors by group, counted across rolled files and services', () => {
    const userData = profile();
    const logger = new Logger('info');
    const [first, middle, last] = [ago(3), ago(2), ago(1)];
    fs.writeFileSync(path.join(userData, 'server-20261225T000000000Z-1.log'), failed(first));
    fs.writeFileSync(
      path.join(userData, 'server.log'),
      `${failed(ago(30))}${failed(middle, { attributes: { repeats: 490 } })}`,
    );
    fs.writeFileSync(
      path.join(logger.logsDir(), 'conduit.log'),
      `${failed(last)}${JSON.stringify({ ts: ago(1), level: 'error', scope: 'git', msg: 'old fault' })}\n${line('fine')}`,
    );
    const { body } = bundle(logger);
    const errors = section(body, ERRORS);
    expect(body.indexOf(ERRORS)).toBeLessThan(body.indexOf('=== conduit.log ==='));
    expect(errors).toContain(
      `492x pty.spawn_failed Error ENOENT, group 0badcafe (first ${iso(first)}, last ${iso(last)})\n  {"time":`,
    );
    expect(errors).toContain('1x git old fault (first ');
    expect(errors.match(/^\d+x /gm)).toHaveLength(2);
    expect(errors).not.toContain('fine');
  });

  it('groups a warning that holds an error, and says when there is none', () => {
    const userData = profile();
    const file = path.join(userData, 'server.log');
    fs.writeFileSync(file, line('fine'));
    expect(section(bundle(new Logger('info')).body, ERRORS)).toBe('(none)');
    fs.writeFileSync(file, failed(ago(1), { severity: 'WARN' }));
    expect(section(bundle(new Logger('info')).body, ERRORS)).toContain('1x pty.spawn_failed');
  });

  it('lists the ten slowest opens of the day, by numbers only', () => {
    const userData = profile();
    const OPENS = 'slowest opens, last 24 hours';
    expect(section(bundle(new Logger('info')).body, OPENS)).toBe('(none)');
    const opened = (durationMs: unknown, hours = 1, more: object = {}) =>
      `${JSON.stringify({
        time: iso(ago(hours)),
        severity: 'INFO',
        event: 'load.opened',
        attributes: {
          kind: 'markdown',
          where: 'other',
          readMs: 5,
          restMs: 40,
          durationMs,
          ...more,
        },
      })}\n`;
    fs.writeFileSync(
      path.join(userData, 'server.log'),
      [
        ...Array.from({ length: 12 }, (_, i) => opened(100 + i)),
        opened(9000, 25),
        opened('8000'),
        opened(700, 1, { kind: '/marker/a.md', path: '/marker/a.md', drawMs: '/marker' }),
        opened(600, 1, { where: 'here', result: 'failed' }),
        opened(500, 1, { queueMs: 300, ahead: 4 }),
      ].join(''),
    );
    const opens = section(bundle(new Logger('info')).body, OPENS).split('\n');
    expect(opens).toHaveLength(11);
    expect(opens[0]).toMatch(/^700 ms {2}unknown, another machine \(readMs 5, restMs 40\) 20/);
    expect(opens[1]).toMatch(/^600 ms {2}markdown, this machine, failed \(/);
    expect(opens[2]).toContain('(readMs 5, queueMs 300, ahead 4, restMs 40)');
    expect(opens[3]).toMatch(/^111 ms /);
    expect(opens[9]).toMatch(/^105 ms /);
    expect(opens[10]).toContain('restMs is what is left of the wait');
    expect(opens.join()).not.toContain('marker');
  });

  it('holds the last 24 hours of all four logs, old and new lines, without their secrets', () => {
    const userData = profile();
    const logger = new Logger('info');
    const secret = `ghp_${'a1B2c3D4'.repeat(5)}`;
    const fresh = (name: string) =>
      `${JSON.stringify({ time: iso(ago(23)), message: `${name}-new ${secret}` })}\n`;
    const stale = (name: string) =>
      `${JSON.stringify({ time: iso(ago(25)), message: `${name}-stale` })}\n`;
    const files = {
      'conduit.log': path.join(logger.logsDir(), 'conduit.log'),
      'server.log': path.join(userData, 'server.log'),
      'supervisor.log': path.join(userData, 'supervisor.log'),
    };
    for (const [name, file] of Object.entries(files))
      fs.writeFileSync(file, `${stale(name)}${line(`${name}-old`, 2)}cut off {\n${fresh(name)}`);
    const tray = (text: string, hours: number) => `${iso(ago(hours))} warn helper ${text}\n`;
    fs.writeFileSync(path.join(userData, 'tray.log.1'), tray(`tray-rolled ${secret}`, 2));
    fs.writeFileSync(
      path.join(userData, 'tray.log'),
      `${tray('tray-stale', 25)}${tray('tray-new', 1)}`,
    );
    const { body } = bundle(logger);
    for (const name of Object.keys(files)) {
      expect(section(body, name)).toContain(`${name}-old`);
      expect(section(body, name)).toContain(`${name}-new [redacted]`);
    }
    expect(section(body, 'tray.log').match(/ warn helper \(text left out\)/g)).toHaveLength(2);
    expect(body).not.toContain('stale');
    expect(body).not.toContain('cut off');
    expect(body).not.toContain(secret);
  });

  it('hides by field and by text what 0.85.1 wrote, and the home folder', () => {
    const userData = profile();
    const logger = new Logger('info');
    const work = path.join(os.homedir(), 'work');
    const old = [
      { msg: 'ran API_TOKEN="abc123secret" npm test', data: {} },
      { msg: 'signed in', data: { password: 'hunter2', kept: 'ok' } },
      { msg: `opened ${work}`, data: { cwd: work } },
      { level: 'error', msg: 'failed with API_TOKEN="abc123secret"', data: { cwd: work } },
    ]
      .map((r) => `${JSON.stringify({ ts: ago(1), level: 'info', scope: 'pty', ...r })}\n`)
      .join('');
    expect(old).toContain('API_TOKEN=\\"abc123secret\\"');
    expect(old).toContain('"data":{"password":"hunter2"');
    // The last is a record that a crash cut inside a secret.
    const text = `${old}{"ts":${ago(1)},"data":{"password":"hunt\n`;
    fs.writeFileSync(path.join(userData, 'server.log'), text);
    fs.writeFileSync(path.join(logger.logsDir(), 'conduit.log'), text);
    const { body } = bundle(logger);
    for (const shown of [
      section(body, ERRORS),
      section(body, 'server.log'),
      section(body, 'conduit.log'),
      logger.readTail(10),
    ]) {
      expect(shown).toContain('API_TOKEN=[redacted]');
      expect(shown).not.toMatch(/abc123secret|hunt/);
      expect(shown).not.toContain(path.basename(os.homedir()));
      expect(shown).toContain('~');
    }
    const lines = section(body, 'server.log').split('\n');
    expect(lines).toHaveLength(4);
    expect(lines.map((one) => JSON.parse(one).data)[1]).toEqual({
      password: '[redacted]',
      kept: 'ok',
    });
  });

  it('leaves the words of tray.log out', () => {
    const userData = profile();
    const at = iso(ago(1));
    fs.writeFileSync(
      path.join(userData, 'tray.log'),
      `${at} error supervisor tray helper spawn failed: Error: spawn /secret/place ENOENT\n${at} odd line\n`,
    );
    const { body } = bundle(new Logger('info'));
    expect(section(body, 'tray.log')).toBe(
      `${at} error supervisor (text left out)\n${at} unknown unknown (text left out)`,
    );
  });

  it('names a missing log as missing', () => {
    const userData = profile();
    fs.writeFileSync(path.join(userData, 'server.log'), line('server-old', 30));
    const { body } = bundle(new Logger('info'));
    expect(section(body, 'supervisor.log')).toBe('(missing)');
    expect(section(body, 'tray.log')).toBe('(missing)');
    expect(section(body, 'server.log')).toBe('(nothing in the last 24 hours)');
  });

  it('stays within 5 MB, keeping the newest of each log, in under a second', () => {
    const userData = profile();
    const logger = new Logger('info');
    const fill = (file: string, name: string, megabytes: number, make: typeof line) => {
      const one = make(`${name} ${'x'.repeat(200)}`);
      const count = Math.ceil((megabytes * MB) / one.length);
      fs.writeFileSync(file, `${make(`${name}-first`)}${one.repeat(count)}${make(`${name}-last`)}`);
    };
    const tray = (text: string) => `${iso(Date.now())} info helper ${text}\n`;
    fill(path.join(logger.logsDir(), 'conduit.log'), 'app', 3, line);
    fill(path.join(userData, 'server.log'), 'server', 3, line);
    fill(path.join(userData, 'supervisor.log'), 'supervisor', 1, line);
    fill(path.join(userData, 'tray.log'), 'tray', 1, tray);
    const start = performance.now();
    const { file, body } = bundle(logger);
    const took = performance.now() - start;
    expect(took).toBeLessThan(1000);
    expect(fs.statSync(file).size).toBeLessThanOrEqual(5 * MB);
    for (const [log, name, megabytes] of [
      ['conduit.log', 'app', 2],
      ['server.log', 'server', 2],
      ['supervisor.log', 'supervisor', 0.5],
    ] as const) {
      const text = section(body, log);
      expect(text).toContain(`${name}-last`);
      expect(text).not.toContain(`${name}-first`);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(megabytes * 1_000_000);
      expect(Buffer.byteLength(text)).toBeGreaterThan(megabytes * 900_000);
    }
  });
});
