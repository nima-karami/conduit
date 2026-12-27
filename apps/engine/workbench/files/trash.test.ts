import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { createTrash, type TrashIo, tellSlowTrash } from './trash';

let root: string;
let home: string;
const at = (...p: string[]) => path.join(root, ...p);
const put = (p: string, text = 'x') => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
};
beforeEach(() => {
  root = testTempDir('conduit-trash-');
  home = at('home');
  mkdirSync(home);
});

function setup(over: Partial<TrashIo> = {}) {
  const run = vi.fn<TrashIo['run']>(async () => {});
  const trash = createTrash({
    platform: 'linux',
    home,
    env: {},
    uid: 1000,
    macTool: '/usr/bin/trash',
    now: () => new Date(2026, 11, 22, 9, 5, 7),
    // `disk` stands for a second drive.
    deviceOf: async (p) => (p === at('disk') || p.startsWith(at('disk') + path.sep) ? 2 : 1),
    run,
    ...over,
  });
  return { trash, run };
}

describe.skipIf(process.platform === 'win32')('Linux', () => {
  const bin = () => path.join(home, '.local/share/Trash');

  it('moves a file to the trash with where it was and when', async () => {
    const file = put(at('work', 'a b%é.txt'), 'kept');
    await setup().trash(file);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(path.join(bin(), 'files', 'a b%é.txt'), 'utf8')).toBe('kept');
    expect(readFileSync(path.join(bin(), 'info', 'a b%é.txt.trashinfo'), 'utf8')).toBe(
      `[Trash Info]\nPath=${path.dirname(file)}/a%20b%25%C3%A9.txt\nDeletionDate=2026-12-22T09:05:07\n`,
    );
    expect(lstatSync(bin()).mode & 0o777).toBe(0o700);
  });

  it('never replaces something already in the trash', async () => {
    const { trash } = setup();
    for (const text of ['one', 'two', 'three']) await trash(put(at('work', 'a.txt'), text));
    put(path.join(bin(), 'files', 'orphan.txt'), 'old');
    await trash(put(at('work', 'orphan.txt'), 'new'));
    const files = readdirSync(path.join(bin(), 'files'));
    const texts = files.map((f) => readFileSync(path.join(bin(), 'files', f), 'utf8'));
    expect(texts.sort()).toEqual(['new', 'old', 'one', 'three', 'two']);
    expect(readdirSync(path.join(bin(), 'info'))).toHaveLength(4);
  });

  it('keeps every file when many with one name go at once', async () => {
    const { trash } = setup();
    const files = Array.from({ length: 20 }, (_, i) => put(at('work', `${i}`, 'same'), `${i}`));
    await Promise.all(files.map((f) => trash(f)));
    const kept = readdirSync(path.join(bin(), 'files'));
    expect(new Set(kept.map((f) => readFileSync(path.join(bin(), 'files', f), 'utf8'))).size).toBe(
      20,
    );
  });

  it('moves a folder whole, and a link without what it points to', async () => {
    const { trash } = setup();
    const inside = put(at('work', 'folder', 'deep', 'a'));
    symlinkSync(at('work', 'folder'), at('work', 'link'));
    await trash(at('work', 'link'));
    expect(existsSync(inside)).toBe(true);
    expect(lstatSync(path.join(bin(), 'files', 'link')).isSymbolicLink()).toBe(true);
    await trash(at('work', 'folder'));
    expect(existsSync(path.join(bin(), 'files', 'folder', 'deep', 'a'))).toBe(true);
  });

  it('uses XDG_DATA_HOME only when it is absolute', async () => {
    await setup({ env: { XDG_DATA_HOME: at('data') } }).trash(put(at('work', 'a')));
    expect(existsSync(at('data', 'Trash', 'files', 'a'))).toBe(true);
    await setup({ env: { XDG_DATA_HOME: 'data' } }).trash(put(at('work', 'b')));
    expect(existsSync(path.join(bin(), 'files', 'b'))).toBe(true);
  });

  it("uses the drive's own trash for a file on another drive", async () => {
    await setup().trash(put(at('disk', 'work', 'a')));
    const own = at('disk', '.Trash-1000');
    expect(existsSync(path.join(own, 'files', 'a'))).toBe(true);
    expect(readFileSync(path.join(own, 'info', 'a.trashinfo'), 'utf8')).toContain('Path=work/a\n');
    expect(existsSync(bin())).toBe(false);
  });

  it("uses a drive's shared trash only when it is sticky and no link", async () => {
    mkdirSync(at('disk', '.Trash'), { recursive: true });
    await setup().trash(put(at('disk', 'a')));
    expect(readdirSync(at('disk', '.Trash'))).toEqual([]);
    chmodSync(at('disk', '.Trash'), 0o1777);
    await setup().trash(put(at('disk', 'b')));
    expect(existsSync(at('disk', '.Trash', '1000', 'files', 'b'))).toBe(true);
  });

  it('refuses a trash that is a link to somewhere else', async () => {
    mkdirSync(at('disk', 'work'), { recursive: true });
    mkdirSync(at('elsewhere'));
    symlinkSync(at('elsewhere'), at('disk', '.Trash-1000'));
    const file = put(at('disk', 'work', 'a'));
    await expect(setup().trash(file)).rejects.toThrow();
    expect(existsSync(file)).toBe(true);
    expect(readdirSync(at('elsewhere'))).toEqual([]);
  });

  it('leaves the file and no note behind when it cannot be moved', async () => {
    const file = put(at('work', 'a'));
    mkdirSync(bin(), { recursive: true });
    writeFileSync(path.join(bin(), 'files'), 'not a folder');
    await expect(setup().trash(file)).rejects.toThrow();
    expect(existsSync(file)).toBe(true);
    const info = path.join(bin(), 'info');
    expect(existsSync(info) ? readdirSync(info) : []).toEqual([]);
  });

  it('refuses a folder that holds the trash itself', async () => {
    const { trash } = setup();
    await trash(put(at('work', 'a')));
    await expect(trash(home)).rejects.toThrow();
    expect(readdirSync(path.join(bin(), 'info'))).toEqual(['a.trashinfo']);
  });

  it('says when there is nothing to delete', async () => {
    await expect(setup().trash(at('gone'))).rejects.toThrow(/no such file/i);
  });
});

describe('a step that takes long', () => {
  it('is told while it still runs, and again with its time', async () => {
    vi.useFakeTimers();
    try {
      const tell = vi.fn();
      const after = (ms: number) => () => new Promise<void>((done) => setTimeout(done, ms));
      const quick = tellSlowTrash(after(2900), tell)('a');
      await vi.advanceTimersByTimeAsync(9000);
      await quick;
      expect(tell).not.toHaveBeenCalled();

      const slow = tellSlowTrash(after(4200), tell)('a');
      await vi.advanceTimersByTimeAsync(3000);
      expect(tell.mock.calls).toEqual([['the trash takes long', 3000]]);
      await vi.advanceTimersByTimeAsync(1200);
      await slow;
      expect(tell.mock.calls.slice(1)).toEqual([['the trash is done', 4200]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Windows', () => {
  const target = "C:\\work\\$(calc) 'a' `b`.txt";
  it('gives PowerShell the path as data, never in the script', async () => {
    const { trash, run } = setup({ platform: 'win32' });
    await trash(target);
    const [file, args, env] = run.mock.calls[0];
    expect(file.toLowerCase()).toContain('powershell.exe');
    expect(args.join(' ')).not.toContain('calc');
    expect(env).toEqual({ CONDUIT_TRASH_PATH: target });
    expect(args.at(-1)).toContain('SendToRecycleBin');
  });
  it('fails when PowerShell does', async () => {
    const run = async () => Promise.reject(new Error('no recycle bin'));
    await expect(setup({ platform: 'win32', run }).trash(target)).rejects.toThrow('no recycle bin');
  });
});

describe.skipIf(process.platform === 'win32')('macOS', () => {
  it("uses the system's own command where it exists", async () => {
    const tool = put(at('bin', 'trash'));
    const { trash, run } = setup({ platform: 'darwin', macTool: tool });
    await trash('/work/-rf');
    expect(run.mock.calls).toEqual([[tool, ['/work/-rf'], {}]]);
  });
  it('else moves it into the Trash under a free name', async () => {
    const { trash, run } = setup({ platform: 'darwin', macTool: at('none') });
    put(path.join(home, '.Trash', 'a.txt'), 'old');
    await trash(put(at('work', 'a.txt'), 'new'));
    const kept = readdirSync(path.join(home, '.Trash'));
    expect(kept).toHaveLength(2);
    expect(kept.every((f) => f.endsWith('.txt'))).toBe(true);
    expect(readFileSync(path.join(home, '.Trash', 'a.txt'), 'utf8')).toBe('old');
    expect(run).not.toHaveBeenCalled();
  });
  it('keeps every file when many with one name go at once', async () => {
    const { trash } = setup({ platform: 'darwin', macTool: at('none') });
    const files = Array.from({ length: 20 }, (_, i) => put(at('work', `${i}`, 'same'), `${i}`));
    await Promise.all(files.map((f) => trash(f)));
    expect(readdirSync(path.join(home, '.Trash'))).toHaveLength(20);
  });
  it('fails for another drive, and keeps the file', async () => {
    const file = put(at('disk', 'a'));
    const { trash } = setup({ platform: 'darwin', macTool: at('none') });
    await expect(trash(file)).rejects.toThrow();
    expect(existsSync(file)).toBe(true);
  });
});
