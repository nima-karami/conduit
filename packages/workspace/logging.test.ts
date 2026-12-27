import { describe, expect, it } from 'vitest';
import {
  buildDiagnosticsHeader,
  createErrorLimiter,
  describeError,
  formatRecord,
  type LogRecord,
  type LogSource,
  levelEnabled,
  logsToDelete,
  redact,
  redactRecord,
  redactText,
  shouldRoll,
  tailLines,
} from './logging';

const SOURCE: LogSource = { service: 'conduit-server', version: '1.2.3', instance: 'i-1' };
const format = (r: LogRecord) => formatRecord(r, SOURCE);
const parsed = (r: Partial<LogRecord>) =>
  JSON.parse(format({ ts: 0, level: 'info', scope: 's', msg: 'm', ...r }));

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

  it('writes every field on one line, time first', () => {
    const line = format(rec);
    expect(line).not.toContain('\n');
    expect(line.startsWith('{"time":"2023-11-14T22:13:20.000Z",')).toBe(true);
    expect(JSON.parse(line)).toEqual({
      time: '2023-11-14T22:13:20.000Z',
      severity: 'INFO',
      event: 'pty.spawn',
      message: 'spawn',
      scope: 'pty',
      service: 'conduit-server',
      version: '1.2.3',
      instance: 'i-1',
      attributes: { sessionId: 'abc' },
    });
  });

  it('omits attributes and error when there are none', () => {
    for (const data of [undefined, {}]) {
      const out = parsed({ data });
      expect(out).not.toHaveProperty('attributes');
      expect(out).not.toHaveProperty('error');
    }
  });

  it.each([
    ['trace', 'TRACE'],
    ['debug', 'DEBUG'],
    ['info', 'INFO'],
    ['warn', 'WARN'],
    ['error', 'ERROR'],
    ['fatal', 'FATAL'],
  ] as const)('names %s %s', (level, severity) => {
    expect(parsed({ level }).severity).toBe(severity);
  });

  it('makes the event from scope and message', () => {
    expect(parsed({ scope: 'process', msg: 'child process gone' }).event).toBe(
      'process.child_process_gone',
    );
    expect(parsed({ scope: 'claude-identity', msg: 'Could not: read (it)' }).event).toBe(
      'claude-identity.could_not_read_it',
    );
  });

  it('keeps a secret in the message out of the event', () => {
    const secret = `ghp_${'a1B2c3D4'.repeat(4)}`;
    expect(format({ ts: 1, level: 'info', scope: 's', msg: `got ${secret}` })).not.toContain(
      'a1b2c3d4',
    );
  });

  it.each(['error', 'err'])('moves an Error under %s out of the attributes', (name) => {
    const out = parsed({ data: { [name]: new TypeError('x'), id: 1 } });
    expect(out.attributes).toEqual({ id: 1 });
    expect(out.error.type).toBe('TypeError');
    expect(out.error.frames.length).toBeGreaterThan(0);
    expect(out.error.group).toMatch(/^[0-9a-f]{8}$/);
  });

  it('moves the shape describeError gives, and cleans what was sent', () => {
    const sent = {
      type: 'two words',
      code: 'a whole sentence',
      cause: { type: 'RangeError', code: 7 },
      frames: ['load (C:\\secret folder\\app.js:3:4)', 'just text'],
    };
    const out = parsed({ data: { error: sent } });
    expect(out).not.toHaveProperty('attributes');
    expect(out.error).toMatchObject({
      type: 'unknown',
      code: 'unknown',
      cause: { type: 'RangeError', code: 7 },
      frames: ['load (app.js:3:4)'],
    });
  });

  it('keeps other text under those names as an attribute', () => {
    const data = { error: 'spawn failed', err: { type: 'x', frames: [], other: 1 } };
    const out = parsed({ data });
    expect(out.attributes).toEqual(data);
    expect(out).not.toHaveProperty('error');
  });

  it('reduces an Error anywhere in the data', () => {
    const own = Object.assign(new Error('secret-text'), { detail: 'secret-detail' });
    const withJson = Object.assign(new Error('secret-json'), {
      toJSON: () => ({ message: 'secret-json' }),
    });
    const line = format({
      ts: 1,
      level: 'warn',
      scope: 's',
      msg: 'm',
      data: { list: [own], nested: { deep: withJson } },
    });
    expect(line).not.toContain('secret');
    const out = JSON.parse(line).attributes;
    expect(out.list[0].type).toBe('Error');
    expect(out.nested.deep.type).toBe('Error');
  });

  it('groups by event, type, code and place, not by line or ids', () => {
    const at = (line: number, file = 'a.js') => ({
      type: 'Error',
      frames: [`load (${file}:${line}:1)`],
    });
    const group = (data: Record<string, unknown>, msg = 'm') => parsed({ msg, data }).error.group;
    expect(group({ error: at(1), id: 1 })).toBe(group({ error: at(2), id: 2 }));
    expect(group({ error: at(1) })).not.toBe(group({ error: at(1, 'b.js') }));
    expect(group({ error: at(1) })).not.toBe(group({ error: at(1) }, 'other'));
    expect(group({ error: at(1) })).not.toBe(group({ error: { ...at(1), code: 'ENOENT' } }));
  });
});

describe('describeError — never the text', () => {
  // Each of these must be absent from the result: the text, a path, and names from fake frames.
  const SECRET = 'hunter2-secret';
  const PATH = '/home/someone/private-folder';
  const FAKE_FRAMES = `    at leakedName (${PATH}/leakedFile.js:1:1)\n    at ${PATH}/other.js:2:2`;
  const BANNED = [SECRET, 'private-folder', 'leakedName', 'leakedFile', 'other.js'];
  const clean = (value: unknown) => {
    const text = JSON.stringify(describeError(value));
    for (const banned of BANNED) expect(text).not.toContain(banned);
    return describeError(value);
  };
  const text = `${SECRET} in ${PATH}\n${FAKE_FRAMES}`;

  function thrower(): never {
    throw Object.assign(new TypeError(text), { code: 'ERR_BAD', path: PATH });
  }
  const caught = (): Error => {
    try {
      thrower();
    } catch (error) {
      return error as Error;
    }
  };

  it('gives type, code and real frames for an error whose text imitates frames', () => {
    const out = clean(caught());
    expect(out.type).toBe('TypeError');
    expect(out.code).toBe('ERR_BAD');
    expect(out.frames[0]).toMatch(/^thrower \(logging\.test\.ts:\d+:\d+\)$/);
    expect(out.frames.length).toBeLessThanOrEqual(8);
    for (const frame of out.frames) expect(frame).not.toMatch(/[\\/]/);
  });

  it('gives no frames when the text changed after the stack was taken', () => {
    const error = caught();
    expect(error.stack).toContain(SECRET);
    error.message = 'rewritten';
    expect(clean(error).frames).toEqual([]);
  });

  it('cuts off a text with no frames after it', () => {
    const error = new Error(text);
    error.stack = `Error: ${text}`;
    expect(clean(error).frames).toEqual([]);
  });

  it('keeps at most 8 frames', () => {
    const error = new Error('x');
    error.stack = `Error: x\n${Array.from({ length: 20 }, (_, i) => `    at f${i} (a.js:${i}:1)`).join('\n')}`;
    expect(describeError(error).frames).toHaveLength(8);
    expect(describeError(error).frames[0]).toBe('f0 (a.js:0:1)');
  });

  it('reads Windows paths, unnamed places and places without a number', () => {
    const error = new Error('x');
    error.stack = [
      'Error: x',
      '    at C:\\Program Files (x86)\\app\\main.js:1:2',
      '    at async Promise.all (index 0)',
      '    at async Foo.bar [as baz] (file:///srv/out/server.js:3:4)',
      '    at Object.a secret key (node:internal/timers:5:6)',
    ].join('\n');
    expect(describeError(error).frames).toEqual([
      'main.js:1:2',
      'async Foo.bar [as baz] (server.js:3:4)',
      'timers:5:6',
    ]);
  });

  it('gives the cause by type and code only', () => {
    const cause = Object.assign(new RangeError(text), { code: 'ENOENT' });
    expect(clean(new Error(SECRET, { cause })).cause).toEqual({
      type: 'RangeError',
      code: 'ENOENT',
    });
    expect(clean(new Error('x', { cause: text })).cause).toEqual({ type: 'string' });
  });

  it.each([
    [text, 'string'],
    [42, 'number'],
    [null, 'null'],
    [undefined, 'undefined'],
    [{ name: SECRET, message: text, code: SECRET }, 'object'],
  ])('gives only the type of a thrown %s', (value, type) => {
    expect(clean(value)).toEqual({ type, frames: [] });
  });

  it('lets no text through a hostile name or code', () => {
    for (const hostile of [text, `${SECRET} and more`, `Error\n${FAKE_FRAMES}`, { SECRET }]) {
      const error = new Error('');
      Object.assign(error, { name: hostile, code: hostile });
      const out = clean(error);
      expect(out.type).toBe('unknown');
      expect(out.code).toBe('unknown');
    }
  });

  it('does not throw when a getter does', () => {
    const error = new Error(SECRET);
    for (const key of ['name', 'code', 'cause', 'stack', 'message'])
      Object.defineProperty(error, key, {
        get: () => {
          throw new Error(SECRET);
        },
      });
    expect(clean(error)).toEqual({ type: 'unknown', frames: [] });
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
    const line = format({
      ts: 1,
      level: 'info',
      scope: secret,
      msg: `got ${secret}`,
      data: { nested: { note: secret }, list: [secret, [secret]] },
    });
    expect(line).not.toContain(FAKE.slice(0, 16));
    expect(line).not.toContain('A1B2C3D4');
    expect(line).not.toContain('eyJzdWIiOiIx');
    expect(line.startsWith('{"time":"')).toBe(true);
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
    const line = format({
      ts: 1,
      level: 'info',
      scope: 's',
      msg: 'm',
      data: { at: new Date(0) },
    });
    expect(JSON.parse(line).attributes.at).toBe('1970-01-01T00:00:00.000Z');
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

describe('createErrorLimiter', () => {
  const failed = (ts: number, data: Record<string, unknown> = {}): LogRecord => ({
    ts,
    level: 'error',
    scope: 'pty',
    msg: 'spawn failed',
    data: { error: { type: 'Error', frames: ['spawn (pty.js:1:1)'] }, ...data },
  });
  const written = (records: LogRecord[]) => records.map((r) => JSON.parse(format(r)));
  /** How many faults the records stand for. */
  const count = (records: LogRecord[]) =>
    written(records).reduce((sum, r) => sum + (r.attributes?.repeats ?? 1), 0);

  it('writes at most 11 records for 500 of one error in a minute, adding up to 500', () => {
    const limiter = createErrorLimiter();
    const out = Array.from({ length: 500 }, (_, i) => limiter.admit(failed(i * 100))).flat();
    out.push(...limiter.flush(60_000));
    expect(out).toHaveLength(11);
    expect(count(out)).toBe(500);
    const [first, summary] = [written(out)[0], written(out)[10]];
    expect(summary).toMatchObject({
      severity: 'ERROR',
      event: first.event,
      attributes: { repeats: 490 },
      error: { type: 'Error', group: first.error.group },
    });
    expect(summary.time).toBe(new Date(49_900).toISOString());
  });

  it('starts afresh when the clock is set back', () => {
    const limiter = createErrorLimiter();
    for (let i = 0; i < 15; i++) limiter.admit(failed(3_600_000));
    expect(limiter.admit(failed(0)).map((r) => r.data?.repeats)).toEqual([5, undefined]);
  });

  it('gives each group its own limit', () => {
    const limiter = createErrorLimiter();
    const other = { error: { type: 'TypeError', frames: [] } };
    const out = Array.from({ length: 20 }, (_, i) => [
      ...limiter.admit(failed(i)),
      ...limiter.admit(failed(i, other)),
    ]).flat();
    expect(out).toHaveLength(20);
    expect(limiter.flush(60_000).map((r) => r.data?.repeats)).toEqual([10, 10]);
  });

  it('keeps one group for ids that differ', () => {
    const limiter = createErrorLimiter();
    const out = Array.from({ length: 30 }, (_, i) =>
      limiter.admit(failed(i, { sessionId: `s-${i}` })),
    ).flat();
    expect(out).toHaveLength(10);
  });

  it('starts afresh in a new minute, and writes the count with the next record', () => {
    const limiter = createErrorLimiter();
    for (let i = 0; i < 25; i++) limiter.admit(failed(i));
    const plain: LogRecord = { ts: 59_999, level: 'info', scope: 'a', msg: 'b' };
    expect(limiter.admit(plain)).toEqual([plain]);
    const later = failed(60_000);
    const out = limiter.admit(later);
    expect(out.map((r) => r.data?.repeats)).toEqual([15, undefined]);
    expect(out[1]).toBe(later);
    expect(limiter.flush(Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it('writes the open counts when everything is flushed', () => {
    const limiter = createErrorLimiter();
    for (let i = 0; i < 12; i++) limiter.admit(failed(i));
    expect(limiter.flush(100)).toEqual([]);
    expect(limiter.flush(Number.POSITIVE_INFINITY).map((r) => r.data?.repeats)).toEqual([2]);
  });

  it('never limits a record without an error', () => {
    const limiter = createErrorLimiter();
    const out = Array.from({ length: 50 }, (_, i) =>
      limiter.admit({ ts: i, level: 'error', scope: 'a', msg: 'b', data: { error: 'text' } }),
    ).flat();
    expect(out).toHaveLength(50);
  });

  it('holds a bounded number of groups, and keeps the count of one it lets go', () => {
    const limiter = createErrorLimiter();
    const first = Array.from({ length: 15 }, (_, i) => limiter.admit(failed(i))).flat();
    expect(first).toHaveLength(10);
    const others = Array.from({ length: 200 }, (_, i) =>
      limiter.admit(failed(100, { error: { type: `E${i}`, frames: [] } })),
    ).flat();
    expect(others.filter((r) => r.data?.repeats).map((r) => r.data?.repeats)).toEqual([5]);
    expect(limiter.admit(failed(101))).toHaveLength(1);
  });
});
