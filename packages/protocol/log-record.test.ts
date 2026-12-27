import { describe, expect, it } from 'vitest';
import {
  createErrorLimiter,
  describeError,
  formatRecord,
  type LogRecord,
  type LogSource,
  redact,
  redactRecord,
  redactText,
} from './log-record';

const SOURCE: LogSource = { service: 'conduit-server', version: '1.2.3', instance: 'i-1' };
const format = (r: LogRecord) => formatRecord(r, SOURCE);
const parsed = (r: Partial<LogRecord>) =>
  JSON.parse(format({ ts: 0, level: 'info', scope: 's', msg: 'm', ...r }));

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

  it.each([
    ['a string', 'secret-text', 'string'],
    ['an object', { type: 'x', frames: [], message: 'secret-text' }, 'object'],
    ['null', null, 'null'],
  ])('gives only the type of %s that was thrown', (_, thrown, type) => {
    const line = format({ ts: 1, level: 'warn', scope: 's', msg: 'm', data: { error: thrown } });
    expect(line).not.toContain('secret');
    expect(JSON.parse(line).error).toMatchObject({ type, frames: [] });
  });

  it('has no error when there was none', () => {
    const out = parsed({ data: { error: undefined, id: 1 } });
    expect(out).not.toHaveProperty('error');
    expect(out.attributes).toEqual({ id: 1 });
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
    expect(out.frames[0]).toMatch(/^thrower \(log-record\.test\.ts:\d+:\d+\)$/);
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
    '/home/me/projects/conduit/packages/protocol/log-record.ts',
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
      limiter.admit({ ts: i, level: 'error', scope: 'a', msg: 'b', data: { detail: 'text' } }),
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

describe('createErrorLimiter — refusals', () => {
  const refused = (ts: number, data: Record<string, unknown> = {}, level = 'warn' as const) => ({
    ts,
    level,
    scope: 'link',
    msg: 'refused',
    traceId: 'a'.repeat(32),
    data: { route: 'mail', result: 'no_access', ...data },
  });
  const repeats = (records: LogRecord[]) => records.map((r) => r.data?.repeats);

  it('limits a warning with a result, and keeps neither a trace id nor its own ids on the count', () => {
    const limiter = createErrorLimiter();
    const out = Array.from({ length: 30 }, (_, i) =>
      limiter.admit(refused(i, { callId: `c-${i}`, action: 'send', method: 'POST' })),
    ).flat();
    expect(out).toHaveLength(10);
    const [count] = limiter.flush(Number.POSITIVE_INFINITY);
    expect(count).toEqual({
      ts: 29,
      level: 'warn',
      scope: 'link',
      msg: 'refused',
      data: { action: 'send', route: 'mail', method: 'POST', result: 'no_access', repeats: 20 },
    });
  });

  it.each(['action', 'route', 'method', 'result'])('counts each %s by itself', (name) => {
    const limiter = createErrorLimiter();
    const out = Array.from({ length: 24 }, (_, i) =>
      limiter.admit(refused(i, { [name]: i % 2 ? 'one' : 'two' })),
    ).flat();
    expect(out).toHaveLength(20);
  });

  it('limits another level only when asked by name', () => {
    const info = { ...refused(0), level: 'info' as const };
    const all = createErrorLimiter();
    const asked = createErrorLimiter();
    const count = (o?: { repeats: boolean }, limiter = all) =>
      Array.from({ length: 20 }, () => limiter.admit(info, o)).flat().length;
    expect(count()).toBe(20);
    expect(count({ repeats: true }, asked)).toBe(10);
  });

  it('leaves a warning without a result alone, and every record that is not a repeat in order', () => {
    const limiter = createErrorLimiter();
    const plain: LogRecord = { ts: 1, level: 'warn', scope: 'a', msg: 'b', data: { route: 'x' } };
    for (let i = 0; i < 20; i++) expect(limiter.admit(plain)).toEqual([plain]);
    for (let i = 0; i < 15; i++) limiter.admit(refused(i));
    const later = refused(60_000, { result: 'other' });
    const out = limiter.admit(later);
    expect(repeats(out)).toEqual([5, undefined]);
    expect(out[1]).toBe(later);
  });

  it('holds a bounded number of kinds, and lets no refusal push out an error', () => {
    const limiter = createErrorLimiter();
    const failed: LogRecord = {
      ts: 0,
      level: 'error',
      scope: 'pty',
      msg: 'spawn failed',
      data: { error: { type: 'Error', frames: [] } },
    };
    for (let i = 0; i < 10; i++) limiter.admit(failed);
    for (let i = 0; i < 15; i++) limiter.admit(refused(1));
    const others = Array.from({ length: 200 }, (_, i) =>
      limiter.admit(refused(2, { result: `r${i}` })),
    ).flat();
    expect(repeats(others).filter(Boolean)).toEqual([5]);
    expect(limiter.admit(failed)).toEqual([]);
  });
});
