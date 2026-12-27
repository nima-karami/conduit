import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { BACKUP_DIR, backUpState } from './state-backup';

const day = (n: number) => new Date(Date.UTC(2027, 0, n));
const preview = (n: number) => `0.86.0-preview.${n}`;
function profile() {
  const dir = testTempDir('state-backup-');
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  put('sessions.json', '{"version":1,"sessions":["one"]}');
  put('conduit-mcp/messages.log', '{"v":1,"id":"a"}\n{"v":2,"id":"b"}\n');
  put('agents.json', '[]');
  put('conduit-mcp/tokens.json', '{"version":1,"rows":["secret"]}');
  put('network/identity.json', '{"version":1,"privateKey":"secret"}');
  put('server-secret', 'secret');
  put('scrollback-a.json', '{"version":2}');
  put('runtime/0.85.1/main.js', 'code');
  const list = () => readdirSync(path.join(dir, BACKUP_DIR)).filter((n) => n.includes('-from-'));
  return { dir, put, list };
}

it('copies what a Stable left before the first Preview reads it, without secrets', () => {
  const { dir, put } = profile();
  const made = backUpState(dir, preview(1), day(1)) ?? '';
  put('sessions.json', '{"version":2}');
  expect(readFileSync(path.join(made, 'sessions.json'), 'utf8')).toContain('one');
  expect(JSON.parse(readFileSync(path.join(made, 'backup.json'), 'utf8'))).toEqual({
    from: null,
    to: preview(1),
    at: '2027-01-01T00:00:00.000Z',
    files: { 'sessions.json': 1, 'conduit-mcp/messages.log': 2, 'agents.json': null },
  });
  const copied = readdirSync(made, { recursive: true, withFileTypes: true }).filter((e) =>
    e.isFile(),
  );
  expect(copied.map((e) => e.name).sort()).toEqual([
    'agents.json',
    'backup.json',
    'messages.log',
    'sessions.json',
  ]);
  if (process.platform !== 'win32') {
    expect(statSync(path.join(made, 'sessions.json')).mode & 0o777).toBe(0o600);
    expect(statSync(made).mode & 0o777).toBe(0o700);
    expect(statSync(path.dirname(made)).mode & 0o777).toBe(0o700);
  }
});

it('makes one for each new version, and none for a restart, a Stable or a new profile', () => {
  const { dir, list } = profile();
  expect(backUpState(dir, '0.85.2', day(1))).toBeNull();
  expect(backUpState(dir, preview(1), day(2))).toMatch(/-from-0\.85\.2$/);
  expect(backUpState(dir, preview(1), day(3))).toBeNull();
  expect(backUpState(dir, preview(2), day(4))).toMatch(/-from-0\.86\.0-preview\.1$/);
  expect(list()).toHaveLength(2);
  expect(backUpState(testTempDir('state-backup-new-'), preview(1))).toBeNull();
});

it('keeps the newest three and the newest from a Stable, however old it is', () => {
  const { dir, list } = profile();
  backUpState(dir, preview(1), day(1));
  backUpState(dir, '0.86.0', day(2));
  for (let n = 3; n <= 8; n++) backUpState(dir, preview(n), day(n));
  expect(list().map((name) => name.slice(0, 10))).toEqual([
    '2027-01-03',
    '2027-01-06',
    '2027-01-07',
    '2027-01-08',
  ]);
  expect(list()[0]).toMatch(/-from-0\.86\.0$/);
});

it('leaves no half backup, and does not call the next one a Stable', () => {
  const { dir, put, list } = profile();
  // A folder in a file's place can't be copied.
  mkdirSync(path.join(dir, 'projects.json'));
  expect(() => backUpState(dir, preview(1), day(1))).toThrow();
  expect(readdirSync(path.join(dir, BACKUP_DIR))).toEqual(['last-start.json']);
  put('sessions.json', '{"version":1}');
  expect(() => backUpState(dir, preview(2), day(2))).toThrow();
  expect(list()).toEqual([]);
  expect(readFileSync(path.join(dir, BACKUP_DIR, 'last-start.json'), 'utf8')).toContain(preview(2));
  expect(existsSync(path.join(dir, 'sessions.json'))).toBe(true);
});
