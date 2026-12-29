import type { FSWatcher } from 'node:fs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConduitDirWatch } from '../../apps/desktop/main/files/conduit-dir-watch';
import {
  conduitDir,
  PLANS_DIR_NAME,
  REVIEW_NOTES_FILE_NAME,
  writePlanCommentsFile,
  writePlanFile,
} from '../../apps/desktop/main/files/conduit-fs';
import { delay, waitFor } from '../../test/helpers/watch-test-helpers';
import { contentHash } from '../workspace/review/review-marks';
import { OpenFileWatcher } from './open-file-watcher';
import type { Place, PlaceListener } from './shared-watches';
import { EXISTS_POLL_MS, namesWatchedDir, watchDirWhilePresent } from './watch-dir';
import { PlanWatcher } from './workbench/plan-watcher';

type Listener = (event: string, filename: string | null) => void;
interface RealWatch {
  dir: string;
  cb: Listener;
  w: FSWatcher;
  close: ReturnType<typeof vi.spyOn>;
}

// Real watches (so real writes still arrive), recorded so a test can hand a callback the
// self-named event Windows produces for a deleted watched directory on any platform. While
// `refuse` is set, opening a watch throws it (inotify ENOSPC, an unsupported filesystem).
const watches: RealWatch[] = [];
let refuse: Error | null = null;
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const watch = (dir: string, ...rest: unknown[]) => {
    if (refuse) throw refuse;
    const cb = rest[rest.length - 1] as Listener;
    const w = (real.watch as (...a: unknown[]) => FSWatcher)(dir, ...rest);
    watches.push({ dir, cb, w, close: vi.spyOn(w, 'close') });
    return w;
  };
  return { ...real, default: { ...real, watch }, watch };
});

// A Mac watches in a thread of its own, where neither the record nor `refuse` above reaches.
vi.mock('./mac-watch', () => ({
  macWatches: {
    add({ dir, recursive }: Place, on: PlaceListener) {
      let open = true;
      const close = () => {
        if (open) w.close();
        open = false;
      };
      const gone = (error?: Error) => {
        if (!open) return;
        close();
        on.gone(error);
      };
      const w = fs.watch(dir, { recursive }, (event, name) => {
        if (name !== null && namesWatchedDir(dir, name)) gone();
        else on.event(event, name);
      });
      w.on('error', gone);
      return { close };
    },
  },
}));

const vanish = (x: RealWatch) => {
  for (let i = 0; i < 1000; i++) x.cb('rename', `\\\\?\\${x.dir}`);
};

/** Delete a watched dir the way a branch switch does, and deliver the self-event it causes. */
const removeWatched = (x: RealWatch) => {
  fs.rmSync(x.dir, { recursive: true, force: true });
  vanish(x);
};

// On Windows the name stays delete-pending until the last handle on it closes.
const recreate = (dir: string) =>
  waitFor(() => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return true;
    } catch {
      return false;
    }
  });

const poll = () => vi.advanceTimersByTime(EXISTS_POLL_MS);

let tmp: string[];
const mkRoot = (): string => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watch-gone-')));
  tmp.push(root);
  return root;
};

beforeEach(() => {
  watches.length = 0;
  refuse = null;
  tmp = [];
  // Only the existence poll is faked; the watches and debounces run on real time.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
  for (const x of watches) x.w.close();
  for (const root of tmp) fs.rmSync(root, { recursive: true, force: true });
});

describe('ConduitDirWatch on a vanished .conduit/', () => {
  it('closes the watch once and never settles on the loop', async () => {
    const root = mkRoot();
    fs.mkdirSync(conduitDir(root));
    const dw = new ConduitDirWatch(20);
    const onEvent = vi.fn(() => true);
    const onSettle = vi.fn();
    dw.start(root, onEvent, onSettle);
    expect(watches).toHaveLength(1);
    removeWatched(watches[0]);
    expect(watches[0].close).toHaveBeenCalledTimes(1);
    expect(onEvent).not.toHaveBeenCalled();
    await delay(100);
    expect(onSettle).not.toHaveBeenCalled();
    dw.stop();
    expect(watches[0].close).toHaveBeenCalledTimes(1);
  });

  it("an 'error' is handled, keeps the pending settle, and re-arms on the poll, not inline", async () => {
    const root = mkRoot();
    fs.mkdirSync(conduitDir(root));
    const dw = new ConduitDirWatch(20);
    const onSettle = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      dw.start(root, () => true, onSettle);
      watches[0].cb('change', REVIEW_NOTES_FILE_NAME);
      expect(() => watches[0].w.emit('error', new Error('EPERM'))).not.toThrow();
      expect(watches[0].close).toHaveBeenCalledTimes(1);
      expect(watches).toHaveLength(1);
      await waitFor(() => onSettle.mock.calls.length === 1);
      poll();
      expect(watches).toHaveLength(2);
    } finally {
      dw.stop();
      warn.mockRestore();
    }
  });

  it('stop() also ends the wait for a missing directory', () => {
    const root = mkRoot();
    const dw = new ConduitDirWatch(20);
    dw.start(root, () => true, vi.fn());
    dw.stop();
    fs.mkdirSync(conduitDir(root));
    poll();
    expect(watches).toHaveLength(0);
  });
});

describe('watchDirWhilePresent on a directory that exists but cannot be watched', () => {
  it('keeps retrying on the poll but warns once per stretch the directory is there', () => {
    const dir = mkRoot();
    const log = vi.fn();
    refuse = new Error('ENOSPC');
    const h = watchDirWhilePresent(dir, { log }, vi.fn());
    try {
      for (let i = 0; i < 5; i++) poll();
      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith('could not watch', refuse);
      refuse = null;
      poll();
      expect(watches).toHaveLength(1);
      watches[0].w.emit('error', new Error('EPERM'));
      refuse = new Error('ENOSPC');
      for (let i = 0; i < 5; i++) poll();
      expect(log).toHaveBeenCalledTimes(1);
      fs.rmSync(dir, { recursive: true, force: true });
      poll();
      fs.mkdirSync(dir);
      poll();
      expect(log).toHaveBeenCalledTimes(2);
    } finally {
      h.close();
    }
  });
});

describe('PlanWatcher when .conduit/plans/ comes back', () => {
  it('deleted, polled while missing, recreated: the next plan written arrives', async () => {
    const root = mkRoot();
    const plans = path.join(conduitDir(root), PLANS_DIR_NAME);
    fs.mkdirSync(plans, { recursive: true });
    const seen: string[] = [];
    const pw = new PlanWatcher((_r, slug) => seen.push(slug), 20);
    try {
      pw.watch(root);
      expect(watches).toHaveLength(1);
      removeWatched(watches[0]);
      expect(watches[0].close).toHaveBeenCalledTimes(1);
      poll();
      expect(watches).toHaveLength(1);
      await recreate(plans);
      poll();
      expect(watches).toHaveLength(2);
      await delay(0);
      await writePlanFile(root, 'next', '# Next\n');
      await waitFor(() => seen.includes('next'), 3000);
    } finally {
      pw.stop();
    }
  });

  it("an 'error' while the dir exists re-arms on the poll and the pending plan still arrives", async () => {
    const root = mkRoot();
    await writePlanFile(root, 'kept', '# Kept\n');
    const seen: string[] = [];
    const pw = new PlanWatcher((_r, slug) => seen.push(slug), 20);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      pw.watch(root);
      fs.writeFileSync(path.join(conduitDir(root), PLANS_DIR_NAME, 'kept.md'), '# Kept, edited\n');
      watches[0].cb('change', 'kept.md');
      watches[0].w.emit('error', new Error('EPERM'));
      expect(watches).toHaveLength(1);
      await waitFor(() => seen.includes('kept'));
      poll();
      expect(watches).toHaveLength(2);
    } finally {
      pw.stop();
      warn.mockRestore();
    }
  });

  it('re-watched after an edit made while unwatched: a plan the renderer was shown is re-sent', async () => {
    const root = mkRoot();
    const file = path.join(conduitDir(root), PLANS_DIR_NAME, 'open.md');
    await writePlanFile(root, 'open', '# Shown\n');
    await writePlanFile(root, 'other', '# Never opened\n');
    const seen: string[] = [];
    const pw = new PlanWatcher((_r, slug, _f, markdown) => seen.push(`${slug}|${markdown}`), 20);
    try {
      pw.recordShown(root, 'open', 'plan', contentHash('# Shown\n'));
      pw.watch(root);
      pw.unwatch(root);
      pw.watch(root);
      await delay(100);
      expect(seen).toEqual([]);
      pw.unwatch(root);
      fs.writeFileSync(file, '# Edited while closed\n');
      pw.watch(root);
      await waitFor(() => seen.length > 0, 3000);
      await delay(100);
      expect(seen).toEqual(['open|# Edited while closed\n']);
    } finally {
      pw.stop();
    }
  });

  // FSEvents reports a write made just before the watch armed as an event after it.
  it('an event that leaves a plan or its comments as they were is not delivered', async () => {
    const root = mkRoot();
    await writePlanFile(root, 'kept', '# Kept\n');
    await writePlanCommentsFile(root, 'kept', {
      version: 1,
      comments: [
        {
          id: 'c-1',
          author: 'human',
          text: 'hi',
          anchor: { index: 0, hash: 'abcd1234', snippet: 'kept' },
          status: 'open',
          createdAt: '2026-11-04T10:00:00.000Z',
        },
      ],
    });
    const seen: string[] = [];
    const pw = new PlanWatcher(
      (_r, slug, file, markdown) => seen.push(`${slug}|${file}|${markdown}`),
      20,
    );
    try {
      pw.watch(root);
      watches[0].cb('change', 'kept.md');
      watches[0].cb('change', 'kept.comments.json');
      watches[0].cb('rename', null);
      await delay(100);
      expect(seen).toEqual([]);
      fs.writeFileSync(path.join(conduitDir(root), PLANS_DIR_NAME, 'kept.md'), '# Kept, edited\n');
      await waitFor(() => seen.length > 0, 3000);
      await delay(100);
      watches[0].cb('change', 'kept.md');
      await delay(100);
      expect(seen).toEqual(['kept|plan|# Kept, edited\n']);
    } finally {
      pw.stop();
    }
  });
});

describe('OpenFileWatcher when a watched file directory comes back', () => {
  it('re-arms without a setPaths, and the next change to the open file is reported', async () => {
    const root = mkRoot();
    const sub = path.join(root, 'src');
    fs.mkdirSync(sub);
    const file = path.join(sub, 'a.ts');
    fs.writeFileSync(file, 'x');
    const changed = vi.fn();
    const ow = new OpenFileWatcher(changed, 20);
    try {
      ow.setWindowPaths(1, [file]);
      expect(watches).toHaveLength(1);
      removeWatched(watches[0]);
      expect(watches[0].close).toHaveBeenCalledTimes(1);
      await recreate(sub);
      poll();
      expect(watches).toHaveLength(2);
      expect(watches[1].dir).toBe(sub);
      await delay(0);
      fs.writeFileSync(file, 'y');
      await waitFor(() => changed.mock.calls.length > 0, 3000);
      expect(changed).toHaveBeenCalledWith(file);
    } finally {
      ow.stop();
    }
  });

  it('recreated with the open files already inside: each is reported without a later edit', async () => {
    const root = mkRoot();
    const sub = path.join(root, 'src');
    fs.mkdirSync(sub);
    const a = path.join(sub, 'a.ts');
    const b = path.join(sub, 'b.ts');
    fs.writeFileSync(a, 'x');
    fs.writeFileSync(b, 'x');
    const changed = vi.fn();
    const ow = new OpenFileWatcher(changed, 20);
    try {
      ow.setWindowPaths(1, [a, b]);
      removeWatched(watches[0]);
      await recreate(sub);
      fs.writeFileSync(a, 'restored');
      fs.writeFileSync(b, 'restored');
      poll();
      expect(watches).toHaveLength(2);
      await waitFor(() => changed.mock.calls.length >= 2, 3000);
      expect(changed.mock.calls.map((c) => c[0]).sort()).toEqual([a, b].sort());
    } finally {
      ow.stop();
    }
  });
});
