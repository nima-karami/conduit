import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { formatRecord, type LogRecord, type LogSource } from '@conduit/protocol/log-record';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../test/helpers/temp-roots';
import { createLogFile, readLogTail } from './log-file';
import { withTrace } from './trace';

const locked = vi.hoisted(() => ({ name: '' }));
// Passes through to the real folder; only a deletion of `locked.name` fails, which no portable
// file permission can arrange for one file.
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    unlinkSync: (file: string) => {
      if (locked.name && file.endsWith(locked.name)) throw new Error('held');
      real.unlinkSync(file);
    },
  };
});

afterEach(() => {
  locked.name = '';
});

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const START = Date.now();

/** Windows lets only some users make a link to a file. */
const canLink = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-file-link-'));
  try {
    fs.symlinkSync(path.join(dir, 'target'), path.join(dir, 'link'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
})();

function setup() {
  const dir = testTempDir('log-file-');
  const clock = { now: START };
  const failures: unknown[] = [];
  const file = path.join(dir, 'server.log');
  const open = (legacy?: RegExp) =>
    createLogFile({
      path: file,
      legacy,
      source: SOURCE,
      now: () => clock.now,
      onFailure: (error) => failures.push(error),
    });
  const tail = (lines: number, maxBytes: number) => readLogTail({ path: file }, lines, maxBytes);
  const names = () => fs.readdirSync(dir).sort();
  const rolled = () => names().filter((name) => /^server-\d{8}T\d{9}Z-\d+\.log$/.test(name));
  const text = () =>
    names()
      .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'))
      .join('');
  /** A file with its write time set, as a log from earlier would have. */
  const put = (name: string, content: string | Buffer, ageDays = 0) => {
    const target = path.join(dir, name);
    fs.writeFileSync(target, content);
    const at = new Date(START - ageDays * DAY);
    fs.utimesSync(target, at, at);
    return target;
  };
  return { dir, file, clock, failures, open, tail, names, rolled, text, put };
}

const SOURCE: LogSource = { service: 'conduit-server', version: '1', instance: 'i' };
const record = (msg: string, ts = START): LogRecord => ({ ts, level: 'info', scope: 's', msg });
/** The line `write(record(msg))` leaves. */
const line = (msg: string, ts = START) => formatRecord(record(msg, ts), SOURCE);
/** A line as versions up to 0.84 wrote it. */
const oldLine = (msg: string, ts = START) => JSON.stringify({ ts, level: 'info', msg });
/** The name a roll at `at` takes. */
const rolledName = (at: number) =>
  `server-${new Date(at).toISOString().replace(/[-:.]/g, '')}-${process.pid}.log`;

describe('rolling', () => {
  it('rolls at 5 MB into a file named for the time and the process', () => {
    const x = setup();
    const log = x.open();
    log.write(record('a'.repeat(5 * MB)));
    log.write(record('next'));
    expect(x.names()).toEqual([rolledName(START), 'server.log']);
    expect(fs.readFileSync(x.file, 'utf8')).toBe(`${line('next')}\n`);
  });

  it('rolls a file whose first record is 7 days old, at the first write of a day', () => {
    const x = setup();
    const log = x.open();
    log.write(record('first'));
    x.clock.now = START + 6 * DAY;
    log.write(record('sixth'));
    expect(x.rolled()).toEqual([]);
    x.clock.now = START + 7 * DAY;
    log.write(record('seventh'));
    expect(x.rolled()).toEqual([rolledName(x.clock.now)]);
    expect(fs.readFileSync(x.file, 'utf8')).toBe(`${line('seventh')}\n`);
  });

  it.each([
    ['new', line],
    ['old', oldLine],
  ])('rolls a file by the age of its %s-shaped first record', (_shape, written) => {
    const x = setup();
    x.put('server.log', `${written('first', START - 6 * DAY)}\n`);
    x.open();
    expect(x.rolled()).toEqual([]);
    x.put('server.log', `${written('first', START - 7 * DAY)}\n`);
    x.open();
    expect(x.rolled()).toHaveLength(1);
  });

  it('keeps the days before through 20 starts in a day', () => {
    const x = setup();
    for (let day = 0; day < 3; day++) {
      x.clock.now = START + day * DAY;
      for (let start = 0; start < 20; start++) x.open().write(record(`${day}-${start}`));
    }
    expect(x.text()).toContain('0-0');
    expect(x.text()).toContain('2-19');
  });

  it('goes on in the same file when a roll fails, and tries again a minute later', () => {
    const x = setup();
    const log = x.open();
    log.write(record('a'.repeat(5 * MB)));
    // A folder with something in it where the rolled file should go makes the rename fail anywhere.
    const blocker = path.join(x.dir, rolledName(START));
    fs.mkdirSync(path.join(blocker, 'inside'), { recursive: true });
    log.write(record('kept'));
    expect(fs.readFileSync(x.file, 'utf8')).toContain('kept');
    expect(x.failures).toHaveLength(1);
    fs.rmSync(blocker, { recursive: true });
    x.clock.now = START + 59_000;
    log.write(record('too-soon'));
    expect(x.rolled()).toEqual([]);
    x.clock.now = START + 60_000;
    log.write(record('after'));
    expect(x.rolled()).toEqual([rolledName(x.clock.now)]);
    expect(fs.readFileSync(x.file, 'utf8')).toBe(`${line('after')}\n`);
  });

  it.skipIf(!canLink)('writes to an active file that is a link, and never rolls it', () => {
    const x = setup();
    const target = x.put('elsewhere.txt', `${line('a'.repeat(5 * MB), START - 30 * DAY)}\n`);
    fs.symlinkSync(target, x.file);
    x.open().write(record('through'));
    expect(x.rolled()).toEqual([]);
    expect(fs.lstatSync(x.file).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toContain('through');
  });

  it('keeps the last lines of a 30 MB file from before', () => {
    const x = setup();
    x.put('server.log', `${'x'.repeat(30 * MB)}\n${oldLine('last-old')}\n`);
    const log = x.open();
    log.write(record('first-new'));
    expect(x.rolled()).toHaveLength(1);
    expect(x.tail(2, 1024)).toBe(`${oldLine('last-old')}\n${line('first-new')}`);
  });

  it('loses no line with two writers on one path', () => {
    const x = setup();
    const writers = [x.open(), x.open()];
    const written: string[] = [];
    for (let i = 0; i < 24; i++) {
      const msg = `line-${i}-`;
      written.push(msg);
      x.clock.now += 1;
      writers[i % 2].write(record(msg + 'a'.repeat(MB / 2)));
    }
    expect(x.rolled().length).toBeGreaterThan(0);
    const all = x.text();
    expect(written.filter((msg) => !all.includes(msg))).toEqual([]);
  });
});

describe('deleting', () => {
  const old = (n: number) => `server-20260101T00000000${n}Z-1.log`;

  it('deletes by age and by total at start', () => {
    const x = setup();
    x.put(old(1), 'a', 24);
    x.put(old(2), Buffer.alloc(9 * MB), 3);
    x.put(old(3), Buffer.alloc(9 * MB), 2);
    x.put(old(4), Buffer.alloc(9 * MB), 1);
    x.open();
    expect(x.names()).toEqual([old(3), old(4)]);
  });

  it('checks again at the first write of each day', () => {
    const x = setup();
    x.put(old(1), 'a', 22);
    const log = x.open();
    log.write(record('today'));
    expect(x.names()).toContain(old(1));
    x.clock.now = START + 2 * DAY;
    log.write(record('later'));
    expect(x.names()).not.toContain(old(1));
  });

  it('leaves every neighbour that is not exactly one of its rolled files', () => {
    const x = setup();
    const neighbours = [
      'server-notes.log',
      'sessions.json',
      'Server-20260101T000000000Z-1.log',
      'server-20260101T000000000Z-1.log.bak',
      'server-20260101T000000000Z.log',
      'myserver-20260101T000000000Z-1.log',
      'conduit-20260101.LOG',
    ];
    for (const name of neighbours) x.put(name, 'keep', 100);
    x.put('conduit-20260101.log', 'legacy', 100);
    x.open(/^conduit-\d{8}(-\d+)?\.log$/);
    expect(x.names()).toEqual([...neighbours].sort());
  });

  it.skipIf(!canLink)('never touches a link that has a matching name', () => {
    const x = setup();
    const outside = testTempDir('log-file-outside-');
    const target = path.join(outside, 'target.log');
    fs.writeFileSync(target, 'precious');
    fs.chmodSync(target, 0o644);
    const long = new Date(START - 100 * DAY);
    fs.utimesSync(target, long, long);
    fs.symlinkSync(target, path.join(x.dir, old(1)));
    x.clock.now = START + 100 * DAY;
    x.open();
    expect(x.names()).toEqual([old(1)]);
    expect(fs.readFileSync(target, 'utf8')).toBe('precious');
    if (process.platform !== 'win32') expect(fs.statSync(target).mode & 0o777).toBe(0o644);
  });

  it('never touches a folder that has a matching name', () => {
    const x = setup();
    fs.mkdirSync(path.join(x.dir, old(1)));
    x.clock.now = START + 100 * DAY;
    x.open();
    expect(x.names()).toEqual([old(1)]);
    expect(x.failures).toEqual([]);
  });

  it('goes on to the other files when one can’t be deleted', () => {
    const x = setup();
    x.put(old(1), 'a', 30);
    x.put(old(2), 'b', 30);
    x.put(old(3), 'c', 30);
    locked.name = old(2);
    x.open();
    expect(x.names()).toEqual([old(2)]);
    expect(x.failures).toHaveLength(1);
  });
});

describe('writing', () => {
  it.skipIf(process.platform === 'win32')('lets only the user read the log files', () => {
    const x = setup();
    const before = [x.put('server.log', `${oldLine('a')}\n`), x.put(rolledName(START - 1), 'b')];
    for (const file of before) fs.chmodSync(file, 0o664);
    const log = x.open();
    for (const file of before) expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.rmSync(x.file);
    log.write(record('new'));
    expect(fs.statSync(x.file).mode & 0o777).toBe(0o600);
  });

  it('drops and counts lines while it can’t write, and says so when it can again', () => {
    const x = setup();
    fs.mkdirSync(x.file);
    const log = x.open();
    log.write(record('one'));
    log.write(record('two'));
    expect(x.failures).toHaveLength(1);
    fs.rmdirSync(x.file);
    x.clock.now = START + 59_000;
    log.write(record('three'));
    expect(fs.existsSync(x.file)).toBe(false);
    x.clock.now = START + 60_000;
    log.write(record('four'));
    const lines = fs.readFileSync(x.file, 'utf8').split('\n');
    expect(JSON.parse(lines[0])).toMatchObject({
      time: new Date(START + 60_000).toISOString(),
      severity: 'WARN',
      event: 'log.lines_lost',
      message: 'lines lost',
      attributes: { count: 3 },
    });
    expect(lines.slice(1)).toEqual([line('four'), '']);
    fs.rmSync(x.file);
    fs.mkdirSync(x.file);
    log.write(record('five'));
    expect(x.failures).toHaveLength(2);
  });
});

it('makes its folder again within a minute of losing it, but not at once', () => {
  const x = setup();
  const log = x.open();
  log.write(record('before'));
  fs.rmSync(x.dir, { recursive: true });
  log.write(record('one'));
  expect(fs.existsSync(x.dir)).toBe(false);
  x.clock.now = START + 60_000;
  log.write(record('two'));
  const lines = fs.readFileSync(x.file, 'utf8').trim().split('\n');
  expect(lines.map((text) => JSON.parse(text).message)).toEqual(['lines lost', 'two']);
});

it('writes the home folder as ~ in a message, a field, a name and a list', () => {
  const x = setup();
  const at = path.join(os.homedir(), 'work', 'a.ts');
  const shown = `~${path.sep}work${path.sep}a.ts`;
  x.open().write({
    ...record(`opened\n${at}`),
    data: { cwd: os.homedir(), files: [at], byPath: { [at]: 1 } },
  });
  const text = fs.readFileSync(x.file, 'utf8');
  expect(JSON.parse(text)).toMatchObject({
    message: `opened\n${shown}`,
    attributes: { cwd: '~', files: [shown], byPath: { [shown]: 1 } },
  });
  expect(text).not.toContain(path.basename(os.homedir()));
});

describe('a line cut short by a full disk', () => {
  it('does not swallow the record after it', () => {
    const x = setup();
    const log = x.open();
    fs.mkdirSync(x.file);
    log.write(record('lost'));
    fs.rmdirSync(x.file);
    fs.writeFileSync(x.file, '{"time":"20');
    x.clock.now = START + 60_000;
    log.write(record('next'));
    const lines = fs.readFileSync(x.file, 'utf8').trim().split('\n');
    expect(lines.slice(1).map((text) => JSON.parse(text).message)).toEqual(['lines lost', 'next']);
  });
});

describe('a record that can’t be written', () => {
  it('is reported, not thrown', () => {
    const x = setup();
    const log = x.open();
    log.write({ ...record('big'), data: { size: 1n } });
    expect(x.failures).toHaveLength(1);
    log.write(record('next'));
    expect(fs.readFileSync(x.file, 'utf8')).toBe(`${line('next')}\n`);
  });
});

describe('repeats', () => {
  const failed = (ts: number): LogRecord => ({
    ...record('failed', ts),
    level: 'error',
    data: { error: new RangeError('x') },
  });
  const read = (file: string) =>
    fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((text) => JSON.parse(text));

  it('are counted, and close writes the open count', () => {
    const x = setup();
    const log = x.open();
    for (let i = 0; i < 500; i++) log.write(failed(START + i));
    expect(read(x.file)).toHaveLength(10);
    log.close();
    const lines = read(x.file);
    expect(lines).toHaveLength(11);
    expect(lines[10].attributes).toEqual({ repeats: 490 });
    expect(lines[10].error.group).toBe(lines[0].error.group);
    log.close();
    expect(read(x.file)).toHaveLength(11);
  });
});

describe('tail', () => {
  it('reads on into the rolled files, newest first, after a roll', () => {
    const x = setup();
    x.put(rolledName(START - 2), 'a\nb\n', 2);
    x.put(rolledName(START - 1), 'c\nd\n', 1);
    x.put('server.log', `${oldLine('e')}\n`);
    expect(x.tail(4, 1024)).toBe(`b\nc\nd\n${oldLine('e')}`);
    expect(x.tail(0, 1024)).toBe('');
  });

  it('stops at the byte limit without showing part of a line', () => {
    const x = setup();
    x.put(rolledName(START - 1), 'older\n', 1);
    x.put('server.log', `${oldLine('first')}\n${oldLine('second')}\n`);
    expect(x.tail(10, oldLine('second').length + 5)).toBe(oldLine('second'));
  });

  it('is empty when there is no log yet', () => {
    expect(setup().tail(10, 1024)).toBe('');
  });

  it('changes nothing in the folder, however old or large the log is', () => {
    const x = setup();
    x.put('server.log', Buffer.alloc(6 * MB, 'x'), 40);
    x.put(rolledName(START - 1), 'old\n', 40);
    const before = x.names();
    x.tail(10, 1024);
    expect(x.names()).toEqual(before);
  });
});

it('adds the current trace id to a record, and none to a count of repeats', () => {
  const { open, file } = setup();
  const log = open();
  const trace = 'd'.repeat(32);
  const fail = (): LogRecord => ({
    ts: START,
    level: 'warn',
    scope: 'a',
    msg: 'b',
    data: { error: new Error('x') },
  });
  withTrace(trace, () => {
    for (let i = 0; i < 12; i++) log.write(fail());
    log.close();
  });
  const records = fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(Object.keys(records[0]).slice(4, 6)).toEqual(['scope', 'trace_id']);
  expect(records.map((r) => r.trace_id)).toEqual([...Array(10).fill(trace), undefined]);
});
