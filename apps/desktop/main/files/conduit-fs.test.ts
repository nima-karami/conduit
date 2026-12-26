import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conduitDir, conduitPath, writePlanFile, writeReviewNotesArtifactFile } from './conduit-fs';

const { waitForRetry } = vi.hoisted(() => ({
  waitForRetry: vi.fn<(ms: number) => Promise<void>>(),
}));

vi.mock('../../../../packages/workspace/atomic-write', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../../packages/workspace/atomic-write')>();
  return {
    ...actual,
    renameWithSharingRetry: (source: string, target: string) =>
      actual.renameWithSharingRetry(source, target, fs.promises.rename, waitForRetry, 'win32'),
  };
});

let root: string;

/** Assert the atomic writers left no `*.tmp` files behind in `.conduit/`. */
function expectNoTempLeftovers() {
  const leftovers = fs.readdirSync(conduitDir(root)).filter((f) => f.endsWith('.tmp'));
  expect(leftovers).toEqual([]);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'conduit-fs-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  waitForRetry.mockReset();
  fs.rmSync(root, { recursive: true, force: true });
});

const noNotes = { version: 1 as const, notes: [] };

describe('conduit-fs resolution', () => {
  it('resolves .conduit/ at the project root, not the install dir', () => {
    expect(conduitDir(root)).toBe(path.join(root, '.conduit'));
    expect(conduitPath(root, 'plans', 'a.md')).toBe(path.join(root, '.conduit', 'plans', 'a.md'));
  });
});

describe('conduit-fs writes', () => {
  it('creates .conduit/ and leaves no temp files behind', async () => {
    await writeReviewNotesArtifactFile(root, noNotes);
    expectNoTempLeftovers();
  });

  it('surfaces write errors instead of swallowing them', async () => {
    // Point the project root at a regular FILE, so mkdir of `<file>/.conduit` fails.
    const filePath = path.join(root, 'not-a-dir');
    fs.writeFileSync(filePath, 'x');
    await expect(writeReviewNotesArtifactFile(filePath, noNotes)).rejects.toThrow();
  });
});

// A `.conduit/` artifact is a user-owned workspace file: a save keeps its mode and refuses a
// read-only one, the same as a file the editor writes. Root bypasses W_OK, so skip it there.
const posixOnly = process.platform === 'win32' || process.getuid?.() === 0;

describe('conduit-fs writes to a user-owned artifact keep its permissions (POSIX)', () => {
  it.skipIf(posixOnly)('saving over a 0755 artifact keeps 0755', async () => {
    await writePlanFile(root, 'kept', 'one');
    const file = conduitPath(root, 'plans', 'kept.md');
    fs.chmodSync(file, 0o755);
    await writePlanFile(root, 'kept', 'two');
    expect(fs.statSync(file).mode & 0o7777).toBe(0o755);
  });

  it.skipIf(posixOnly)('a read-only artifact is refused and left untouched', async () => {
    await writePlanFile(root, 'kept', 'one');
    const file = conduitPath(root, 'plans', 'kept.md');
    fs.chmodSync(file, 0o444);
    await expect(writePlanFile(root, 'kept', 'two')).rejects.toThrow('read-only');
    expect(fs.readFileSync(file, 'utf8')).toBe('one');
    expect(fs.statSync(file).mode & 0o7777).toBe(0o444);
    expectNoTempLeftovers();
  });
});

describe('conduit artifact write ordering', () => {
  it('finishes a sharing-violation retry before starting the next write to the same plan', async () => {
    const realRename = fs.promises.rename;
    vi.spyOn(fs.promises, 'rename')
      .mockImplementation(realRename)
      .mockRejectedValueOnce(Object.assign(new Error('sharing violation'), { code: 'EPERM' }));
    const mkdir = vi.spyOn(fs.promises, 'mkdir');
    const retryStarted = Promise.withResolvers<void>();
    const allowRetry = Promise.withResolvers<void>();
    waitForRetry.mockImplementationOnce(() => {
      retryStarted.resolve();
      return allowRetry.promise;
    });
    const first = writePlanFile(root, 'ordering', 'first');
    await retryStarted.promise;
    const second = writePlanFile(root, 'ordering', 'second');
    const directoryCreationsDuringRetry = mkdir.mock.calls.length;
    allowRetry.resolve();
    await Promise.all([first, second]);
    expect(directoryCreationsDuringRetry).toBe(1);
    expect(fs.readFileSync(conduitPath(root, 'plans', 'ordering.md'), 'utf8')).toBe('second');
  });

  it('unblocks the next write after a terminal failure and deletes the settled queue entry', async () => {
    const target = conduitPath(root, 'plans', 'ordering.md');
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    const deleteEntry = vi.spyOn(Map.prototype, 'delete');
    const realRename = fs.promises.rename;
    const error = Object.assign(new Error('permanent failure'), { code: 'ENOENT' });
    vi.spyOn(fs.promises, 'rename').mockImplementation(realRename).mockRejectedValueOnce(error);
    const first = writePlanFile(root, 'ordering', 'first');
    const second = writePlanFile(root, 'ordering', 'second');
    await expect(first).rejects.toBe(error);
    await second;
    expect(fs.readFileSync(target, 'utf8')).toBe('second');
    expect(deleteEntry).toHaveBeenCalledWith(key);
  });
});
