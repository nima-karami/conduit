import { describe, expect, it } from 'vitest';
import {
  buildDiagnosticsHeader,
  formatRecord,
  type LogRecord,
  levelEnabled,
  logsToDelete,
  redact,
  redactRecord,
  redactText,
  shouldRoll,
  tailLines,
} from './logging';

describe('levelEnabled — ordering gate', () => {
  it('off silences every level', () => {
    for (const m of ['error', 'warn', 'info', 'debug', 'trace'] as const) {
      expect(levelEnabled('off', m)).toBe(false);
    }
  });

  it('error only lets error through', () => {
    expect(levelEnabled('error', 'error')).toBe(true);
    expect(levelEnabled('error', 'warn')).toBe(false);
    expect(levelEnabled('error', 'info')).toBe(false);
    expect(levelEnabled('error', 'debug')).toBe(false);
    expect(levelEnabled('error', 'trace')).toBe(false);
  });

  it('info lets error/warn/info through but not debug/trace', () => {
    expect(levelEnabled('info', 'error')).toBe(true);
    expect(levelEnabled('info', 'warn')).toBe(true);
    expect(levelEnabled('info', 'info')).toBe(true);
    expect(levelEnabled('info', 'debug')).toBe(false);
    expect(levelEnabled('info', 'trace')).toBe(false);
  });

  it('debug lets debug through but not trace', () => {
    expect(levelEnabled('debug', 'debug')).toBe(true);
    expect(levelEnabled('debug', 'trace')).toBe(false);
  });

  it('trace (most verbose) lets everything through', () => {
    for (const m of ['error', 'warn', 'info', 'debug', 'trace'] as const) {
      expect(levelEnabled('trace', m)).toBe(true);
    }
  });
});

describe('formatRecord — JSONL line', () => {
  const rec: LogRecord = {
    ts: 1_700_000_000_000,
    level: 'info',
    scope: 'pty',
    msg: 'spawn',
    data: { sessionId: 'abc' },
  };

  it('produces a single line with no trailing newline', () => {
    const line = formatRecord(rec);
    expect(line).not.toContain('\n');
  });

  it('round-trips via JSON.parse', () => {
    const parsed = JSON.parse(formatRecord(rec));
    expect(parsed).toEqual({
      ts: 1_700_000_000_000,
      level: 'info',
      scope: 'pty',
      msg: 'spawn',
      data: { sessionId: 'abc' },
    });
  });

  it('omits data when absent', () => {
    const parsed = JSON.parse(formatRecord({ ts: 1, level: 'warn', scope: 'app', msg: 'hi' }));
    expect(parsed.data).toBeUndefined();
    expect(parsed.msg).toBe('hi');
  });
});

describe('redact — masks sensitive keys', () => {
  it('returns undefined for undefined input', () => {
    expect(redact(undefined)).toBeUndefined();
  });

  it('masks top-level token/secret/password/authorization/cookie/apikey keys', () => {
    const out = redact({
      token: 'abc',
      secret: 'xyz',
      password: 'p',
      authorization: 'Bearer z',
      cookie: 'sid=1',
      apikey: 'k',
      api_key: 'k2',
    });
    expect(out).toEqual({
      token: '[redacted]',
      secret: '[redacted]',
      password: '[redacted]',
      authorization: '[redacted]',
      cookie: '[redacted]',
      apikey: '[redacted]',
      api_key: '[redacted]',
    });
  });

  it('matches sensitive keys case-insensitively and as substrings', () => {
    const out = redact({ ACCESS_TOKEN: 'a', GitHubSecret: 'b', myPassword: 'c' }) as Record<
      string,
      unknown
    >;
    expect(out.ACCESS_TOKEN).toBe('[redacted]');
    expect(out.GitHubSecret).toBe('[redacted]');
    expect(out.myPassword).toBe('[redacted]');
  });

  it('masks an env-like catch (keys ending in _KEY or named env)', () => {
    const out = redact({ STRIPE_KEY: 'sk', env: { PATH: '/usr/bin' } }) as Record<string, unknown>;
    expect(out.STRIPE_KEY).toBe('[redacted]');
    expect(out.env).toBe('[redacted]');
  });

  it('masks nested objects and arrays of objects', () => {
    const out = redact({
      outer: { token: 't', keep: 'ok' },
      list: [{ password: 'p' }, { keep: 'ok2' }],
    }) as Record<string, unknown>;
    expect(out.outer).toEqual({ token: '[redacted]', keep: 'ok' });
    expect(out.list).toEqual([{ password: '[redacted]' }, { keep: 'ok2' }]);
  });

  it('leaves paths and repo data intact', () => {
    const data = {
      path: 'G:/awby/projects/conduit',
      branch: 'main',
      sessionId: 'sess-1',
      dirty: true,
    };
    expect(redact({ ...data })).toEqual(data);
  });

  it('does not mutate the input', () => {
    const input = { token: 'abc', nested: { secret: 'z' } };
    redact(input);
    expect(input.token).toBe('abc');
    expect(input.nested.secret).toBe('z');
  });
});

// Built from parts so the repository's secret scan doesn't read them as real.
const FAKE = 'a1B2c3D4'.repeat(5);
const SHAPES: [string, string][] = [
  ['GitHub', `ghp_${FAKE.slice(0, 36)}`],
  ['GitHub fine-grained', `github_pat_${FAKE}`],
  ['sk-', `sk-${FAKE}`],
  ['Slack', `xoxb-${'1234567890-'.repeat(2)}${FAKE.slice(0, 24)}`],
  ['npm', `npm_${FAKE.slice(0, 36)}`],
  ['AWS', `AKIA${'A1B2C3D4'.repeat(2)}`],
  ['Google key', `AIza${FAKE.slice(0, 35)}`],
  ['Google access token', `ya29.${FAKE}`],
  ['signed token', ['eyJhbGciOi', 'eyJzdWIiOiIx', FAKE].join('.')],
  [
    'private key block',
    `-----BEGIN ${'PRIVATE KEY'}-----\n${FAKE}\n-----END ${'PRIVATE KEY'}-----`,
  ],
  ['cut-off private key block', `-----BEGIN RSA ${'PRIVATE KEY'}-----\n${FAKE}`],
];

describe('secret names', () => {
  const masked = (name: string) => redact({ [name]: 'v' })?.[name] === '[redacted]';

  it.each([
    'sshkey',
    'STRIPE_KEY',
    'authtoken',
    'apiKeys',
    'signing-key',
    'env',
    'hcEnv',
    'ENV_VARS',
    'child-env',
    'Cookie',
  ])('hides %s', (name) => {
    expect(masked(name)).toBe(true);
  });

  it.each(['environment', 'keyboard', 'envelope', 'keyCode', 'sessionId'])('keeps %s', (name) => {
    expect(masked(name)).toBe(false);
  });
});

describe('redactText — known shapes', () => {
  it.each(SHAPES)('hides a %s secret and keeps the words around it', (_name, secret) => {
    const out = redactText(`before ${secret}`);
    expect(out).toBe('before [redacted]');
  });

  it.each(SHAPES)('hides a %s secret in every part of a record', (_name, secret) => {
    const line = formatRecord({
      ts: 1,
      level: 'info',
      scope: secret,
      msg: `got ${secret}`,
      data: { nested: { note: secret }, list: [secret, [secret]] },
    });
    expect(line).not.toContain(FAKE.slice(0, 16));
    expect(line).not.toContain('A1B2C3D4');
    expect(line).not.toContain('eyJzdWIiOiIx');
    expect(line.startsWith('{"ts":1,')).toBe(true);
  });

  it.each([
    [`Authorization: Bearer ${FAKE}`, 'Authorization: Bearer [redacted]'],
    [`sent basic ${'dXNlcjpw' + 'YXNzd29yZA=='}`, 'sent basic [redacted]'],
    [`run GITHUB_TOKEN=abc123 now`, 'run GITHUB_TOKEN=[redacted] now'],
    [`PASSWORD="two words" ok`, 'PASSWORD=[redacted] ok'],
    [`PASSWORD='never closed`, 'PASSWORD=[redacted]'],
    [`cli --api-key abc123 --verbose`, 'cli --api-key [redacted] --verbose'],
    [`cli --password=abc123`, 'cli --password=[redacted]'],
    [`cli --token --verbose`, 'cli --token --verbose'],
    [`clone https://me:pw@example.com/a/b`, 'clone https://[redacted]@example.com/a/b'],
    [`clone https://pat@example.com`, 'clone https://[redacted]@example.com'],
    [
      `open https://example.com/cb?code=abc&x=1 done`,
      'open https://example.com/cb?[redacted] done',
    ],
    [`open wss://example.com/s#frag`, 'open wss://example.com/s#[redacted]'],
  ])('%s', (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it.each([
    '/home/me/projects/conduit/packages/workspace/logging.ts',
    'C:\\Users\\me\\AppData\\Roaming\\Conduit\\server.log',
    'ee2957c0d4f1a2b3c4d5e6f708192a3b4c5d6e7f',
    '3f2b8c1e-9a4d-4c6b-8e1f-2a7d5b9c0e13',
    'task-runner-with-a-rather-long-name in disk-space-report-directory',
    'npm_config_user_agent',
    'Basic authentication failed; the bearer is unknown',
    'environment=production keyboard=us',
    'https://example.com/a/b and user@example.com',
  ])('leaves %s alone', (text) => {
    expect(redactText(text)).toBe(text);
  });

  it.each([
    ['prose', 'the quick brown fox. '],
    ['one long run', 'a'],
    ['signed-token starts', 'eyJ'],
    ['scheme starts', 'a.'],
    ['dashes', '-'],
    ['bearer words', 'Bearer '],
    ['key block starts', `-----BEGIN ${'PRIVATE KEY'}-----`],
  ])('does not take quadratic time on 100 kB of %s', (_name, piece) => {
    const text = piece.repeat(Math.ceil(100_000 / piece.length));
    const start = performance.now();
    redactText(text);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('redactRecord', () => {
  it('neither hangs nor throws on a value that contains itself', () => {
    const data: Record<string, unknown> = { name: 'loop' };
    data.self = data;
    data.list = [data];
    const out = redactRecord({ ts: 1, level: 'info', scope: 's', msg: 'm', data });
    expect(out.data).toEqual({ name: 'loop', self: '[circular]', list: ['[circular]'] });
  });

  it('keeps a value that appears twice without containing itself', () => {
    const shared = { a: 1 };
    const out = redactRecord({
      ts: 1,
      level: 'info',
      scope: 's',
      msg: 'm',
      data: { shared, b: shared },
    });
    expect(out.data).toEqual({ shared: { a: 1 }, b: { a: 1 } });
  });

  it('writes a value the way JSON would', () => {
    const line = formatRecord({
      ts: 1,
      level: 'info',
      scope: 's',
      msg: 'm',
      data: { at: new Date(0) },
    });
    expect(JSON.parse(line).data.at).toBe('1970-01-01T00:00:00.000Z');
  });
});

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 26);

describe('shouldRoll — size and age', () => {
  it('rolls at 5 MB', () => {
    expect(shouldRoll(5 * MB - 1, NOW, NOW)).toBe(false);
    expect(shouldRoll(5 * MB, NOW, NOW)).toBe(true);
  });

  it('rolls when the first record is 7 days old', () => {
    expect(shouldRoll(10, NOW - 7 * DAY + 1, NOW)).toBe(false);
    expect(shouldRoll(10, NOW - 7 * DAY, NOW)).toBe(true);
  });

  it('rolls a file whose first record can’t be read, unless it is empty', () => {
    expect(shouldRoll(10, null, NOW)).toBe(true);
    expect(shouldRoll(0, null, NOW)).toBe(false);
  });
});

describe('logsToDelete — 23 days and 20 MB', () => {
  const file = (name: string, size: number, ageDays: number) => ({
    name,
    size,
    mtimeMs: NOW - ageDays * DAY,
  });

  it('deletes files last written over 23 days ago', () => {
    expect(logsToDelete([file('a', 1, 23), file('b', 1, 23.01), file('c', 1, 1)], NOW)).toEqual([
      'b',
    ]);
  });

  it('then deletes the oldest until the total is 20 MB or less', () => {
    const files = [file('new', 8 * MB, 1), file('old', 8 * MB, 3), file('mid', 8 * MB, 2)];
    expect(logsToDelete(files, NOW)).toEqual(['old']);
    expect(logsToDelete([file('a', 10 * MB, 1), file('b', 10 * MB, 2)], NOW)).toEqual([]);
  });

  it('deletes the newest only for its age', () => {
    expect(logsToDelete([file('huge', 30 * MB, 1), file('older', 1, 2)], NOW)).toEqual(['older']);
    expect(logsToDelete([file('huge', 30 * MB, 24)], NOW)).toEqual(['huge']);
  });
});

describe('buildDiagnosticsHeader — version/OS facts only', () => {
  const info = {
    appVersion: '0.5.1',
    electron: '42.4.0',
    chrome: '130.0.0',
    node: '22.0.0',
    platform: 'win32',
    osRelease: '10.0.22621',
    ts: 1_700_000_000_000,
  };

  it('includes each supplied version/OS fact', () => {
    const h = buildDiagnosticsHeader(info);
    expect(h).toContain('0.5.1');
    expect(h).toContain('42.4.0');
    expect(h).toContain('130.0.0');
    expect(h).toContain('22.0.0');
    expect(h).toContain('win32 10.0.22621');
  });

  it('renders the timestamp as an ISO string', () => {
    expect(buildDiagnosticsHeader(info)).toContain(new Date(info.ts).toISOString());
  });

  it('never embeds a raw process.env dump (no PATH/USERPROFILE-style leakage)', () => {
    // The header is built from explicit fields only — guard against a future change that
    // interpolates the environment wholesale.
    const h = buildDiagnosticsHeader({ ...info, osRelease: 'PATH=/should/not/appear' });
    // The osRelease field is passed through by design, but nothing else env-like leaks.
    expect(h).not.toContain('USERPROFILE');
    expect(h).not.toContain('process.env');
  });
});

describe('tailLines — bounded recent tail', () => {
  const text = 'a\nb\nc\nd\ne\n';

  it('returns the last n lines', () => {
    expect(tailLines(text, 2)).toBe('d\ne');
    expect(tailLines(text, 3)).toBe('c\nd\ne');
  });

  it('returns everything when n exceeds the line count', () => {
    expect(tailLines(text, 99)).toBe('a\nb\nc\nd\ne');
  });

  it('ignores a single trailing newline (no empty final line)', () => {
    expect(tailLines('x\n', 5)).toBe('x');
  });

  it('returns empty for n <= 0', () => {
    expect(tailLines(text, 0)).toBe('');
    expect(tailLines(text, -1)).toBe('');
  });
});
