import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createEngineKeyStore, DamagedDeviceKeys } from './identity/key-store';
import {
  checkWindowsStorage,
  openPrivateDatabase,
  openReplaceableDatabase,
  repairPrivateStorage,
  UnsafePrivateStorage,
} from './private-storage';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
it('checks actual Windows folder ACLs for both Roaming and Local profiles', () => {
  vi.stubEnv('SystemRoot', 'C:/Windows');
  try {
    for (const area of ['Roaming', 'Local']) {
      const root = 'C:/Users/u/AppData/' + area + '/Conduit/network/device';
      checkWindowsStorage(root, ['device.json'], 'identity');
      const args = vi.mocked(execFileSync).mock.calls.at(-1);
      expect(JSON.stringify(args)).toContain('Get-Acl');
      expect(JSON.stringify(args)).not.toContain('LocalApplicationData');
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("does not hand Windows PowerShell another PowerShell's module path", () => {
  vi.stubEnv('SystemRoot', 'C:/Windows');
  vi.stubEnv('PSModulePath', 'C:/Program Files/PowerShell/7/Modules');
  try {
    checkWindowsStorage('C:/data', [], 'identity');
    const options = vi.mocked(execFileSync).mock.calls.at(-1)?.[2] as { env: NodeJS.ProcessEnv };
    expect(Object.keys(options.env).filter((key) => /^psmodulepath$/i.test(key))).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('says what Windows answered when the check itself could not run', () => {
  vi.stubEnv('SystemRoot', 'C:/Windows');
  vi.mocked(execFileSync).mockImplementationOnce(() => {
    throw Object.assign(new Error('Command failed'), { status: 1, stderr: 'no Get-Acl here\r\n' });
  });
  try {
    expect(() => checkWindowsStorage('C:/data', [], 'identity')).toThrow(
      'Windows could not check who may open Engine identity: no Get-Acl here',
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it('tells a refusal, a timeout and any other failure apart by a code', () => {
  const cases = [
    [{ status: 3, stderr: '' }, 'STORAGE_UNSAFE'],
    [{ status: null, code: 'ETIMEDOUT', stderr: '' }, 'STORAGE_CHECK_TIMED_OUT'],
    // The refusal came just as the time ran out, and stays a refusal.
    [{ status: 3, code: 'ETIMEDOUT', stderr: '' }, 'STORAGE_UNSAFE'],
    [{ status: 1, stderr: 'no Get-Acl here' }, 'STORAGE_CHECK_FAILED'],
    [{ status: null, code: 'ENOENT' }, 'STORAGE_CHECK_FAILED'],
  ] as const;
  for (const [failure, code] of cases) {
    vi.mocked(execFileSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('Command failed'), failure);
    });
    onWindows(() =>
      expect(() => checkWindowsStorage('C:/data', [], 'identity')).toThrow(
        expect.objectContaining({ code }),
      ),
    );
  }
});

/** Runs it as on Windows, and tells what each start of PowerShell was asked for. */
function onWindows(run: () => void) {
  const system = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!system) throw new Error('No platform');
  vi.stubEnv('SystemRoot', 'C:/Windows');
  vi.mocked(execFileSync).mockClear();
  Object.defineProperty(process, 'platform', { ...system, value: 'win32' });
  try {
    run();
  } finally {
    Object.defineProperty(process, 'platform', system);
    vi.unstubAllEnvs();
  }
  return vi.mocked(execFileSync).mock.calls.map(([, , options]) => {
    const env = (options as { env: NodeJS.ProcessEnv }).env;
    return [env.CONDUIT_PRIVATE_FILES, env.CONDUIT_REPAIR_PRIVATE_STORAGE];
  });
}
function refuse(): never {
  throw Object.assign(new Error('Command failed'), { status: 3, stderr: '' });
}
it('starts PowerShell once to make a database folder private and check what is inside', () => {
  const dir = join(folder(), 'starts');
  const asked = onWindows(() => openPrivateDatabase(dir, 'a.sqlite', 'test').close());
  expect(asked).toEqual([
    [JSON.stringify(['a.sqlite', 'a.sqlite-wal', 'a.sqlite-shm', 'a.sqlite-journal']), 'folder'],
  ]);
});
it('makes no database on Windows where the check refuses', () => {
  const dir = folder();
  vi.mocked(execFileSync).mockImplementationOnce(refuse);
  onWindows(() =>
    expect(() => openPrivateDatabase(dir, 'a.sqlite', 'test')).toThrow(UnsafePrivateStorage),
  );
  expect(readdirSync(dir)).toEqual([]);
});
it('repairs a file on Windows only where that is asked', () => {
  const dir = folder();
  writeFileSync(join(dir, 'a.sqlite'), '');
  expect(onWindows(() => repairPrivateStorage(dir, true, 'test'))).toEqual([['[]', 'folder']]);
  expect(onWindows(() => repairPrivateStorage(join(dir, 'a.sqlite'), false, 'test'))).toEqual([
    ['["a.sqlite"]', 'all'],
  ]);
  expect(onWindows(() => checkWindowsStorage(dir, ['a.sqlite'], 'test'))).toEqual([
    ['["a.sqlite"]', 'none'],
  ]);
});
it('starts PowerShell once to read the device keys, and tells a loose file from a loose folder', () => {
  const keys = createEngineKeyStore(folder());
  const check = ['["device.json"]', 'folder'];
  expect(onWindows(() => expect(keys.membership()).toBeNull())).toEqual([check]);

  vi.mocked(execFileSync).mockImplementationOnce(refuse);
  expect(onWindows(() => expect(() => keys.membership()).toThrow(DamagedDeviceKeys))).toEqual([
    check,
    ['[]', 'folder'],
  ]);

  vi.mocked(execFileSync).mockImplementationOnce(refuse).mockImplementationOnce(refuse);
  onWindows(() => expect(() => keys.membership()).toThrow(UnsafePrivateStorage));
});

function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-private-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
it('sets a damaged database aside and goes on with a new one', () => {
  const pages = (dir: string) => {
    const db = openPrivateDatabase(dir, 'a.sqlite', 'test');
    db.exec('CREATE TABLE t(x TEXT) STRICT');
    const add = db.prepare('INSERT INTO t VALUES(?)');
    for (let i = 0; i < 200; i++) add.run('x'.repeat(500));
    db.close();
    const file = readFileSync(join(dir, 'a.sqlite'));
    // The first page is whole, so opening it alone shows nothing.
    file.fill(7, 4096, 4096 * 6);
    return file;
  };
  for (const make of [() => Buffer.from('not a database, but long enough to be read'), pages]) {
    const dir = folder();
    const bytes = make(dir);
    writeFileSync(join(dir, 'a.sqlite'), bytes, { mode: 0o600 });
    const damaged = vi.fn();
    const open = () => openReplaceableDatabase(dir, 'a.sqlite', 'test', damaged);
    let db = open();
    expect(damaged).toHaveBeenCalledOnce();
    db.exec('CREATE TABLE kept(x TEXT) STRICT');
    db.close();
    expect(readFileSync(join(dir, 'a.damaged.sqlite'))).toEqual(bytes);
    db = open();
    expect(db.prepare('SELECT count(*) AS n FROM kept').get()).toEqual({ n: 0 });
    db.close();
    expect(damaged).toHaveBeenCalledOnce();
  }
});
it('nothing left beside a damaged file is read into the new one', () => {
  const dir = folder();
  const path = join(dir, 'a.sqlite');
  const writer = openPrivateDatabase(dir, 'a.sqlite', 'test');
  onTestFinished(() => writer.close());
  writer.exec('PRAGMA journal_mode=WAL;CREATE TABLE t(x TEXT) STRICT;PRAGMA wal_checkpoint');
  // Only a part is in here, so the damaged file can't be read with its help.
  writer.exec("INSERT INTO t VALUES('late')");
  const wal = readFileSync(`${path}-wal`);
  const other = folder();
  const copy = join(other, 'a.sqlite');
  writeFileSync(copy, 'not a database, but long enough to be read', { mode: 0o600 });
  writeFileSync(`${copy}-wal`, wal, { mode: 0o600 });
  const damaged = vi.fn();
  const db = openReplaceableDatabase(other, 'a.sqlite', 'test', damaged);
  onTestFinished(() => db.close());
  expect(damaged).toHaveBeenCalledOnce();
  expect(existsSync(`${copy}-wal`)).toBe(false);
  db.exec('CREATE TABLE t(x TEXT) STRICT');
  expect(db.prepare('SELECT x FROM t').all()).toEqual([]);
});
it('never sets a database aside because another program has it', () => {
  const dir = folder();
  const first = openPrivateDatabase(dir, 'a.sqlite', 'test');
  onTestFinished(() => first.close());
  first.exec('CREATE TABLE t(x TEXT) STRICT;BEGIN EXCLUSIVE');
  const damaged = vi.fn();
  expect(() => openReplaceableDatabase(dir, 'a.sqlite', 'test', damaged)).toThrow('locked');
  expect(damaged).not.toHaveBeenCalled();
  expect(readdirSync(dir).filter((name) => name.includes('damaged'))).toEqual([]);
});
