import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ServerEvent,
  ServerEvents,
} from '../../../packages/workspace/contracts/server-protocol';
import type { TermGeometry } from '../../../packages/workspace/protocol';
import {
  diskScrollbackFiles,
  GAP_MARKER,
  type ScrollbackFiles,
  ServerScrollback,
} from '../scrollback';
import { scrollbackFileName } from './scrollback-files';
import {
  coldReplay,
  RingBuffer,
  restoreScrollback,
  serializeScrollback,
} from './scrollback-persistence';

const SIZE: TermGeometry = { cols: 80, rows: 24 };

let disk: Map<string, string>;
let shown: Array<{ type: ServerEvent; data: unknown }>;
let recording: boolean;
let size: TermGeometry | undefined;

function make(overrides?: Partial<ScrollbackFiles>) {
  const files: ScrollbackFiles = {
    read: (name) => disk.get(name),
    write: (name, blob) => {
      disk.set(name, blob);
    },
    remove: (name) => {
      disk.delete(name);
    },
    ...overrides,
  };
  return new ServerScrollback({
    files,
    emit: <E extends ServerEvent>(type: E, data: ServerEvents[E]) => shown.push({ type, data }),
    sizeOf: () => size,
    recording: () => recording,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  disk = new Map();
  shown = [];
  recording = true;
  size = SIZE;
});
afterEach(() => vi.useRealTimers());

const onDisk = (id: string) => {
  const r = restoreScrollback(disk.get(scrollbackFileName(id)));
  return r.kind === 'ok' ? r.scrollback.segments : undefined;
};

describe('ServerScrollback', () => {
  it('appends to the ring and persists it debounced', () => {
    const s = make();
    s.append('a', 'one', SIZE);
    s.append('a', 'two', SIZE);
    vi.runAllTimers();
    expect(onDisk('a')).toEqual([{ data: 'onetwo', geometry: SIZE }]);
  });

  it('a gap appends a marker and the paint; the ring never resets', () => {
    const s = make();
    s.append('a', 'before', SIZE);
    s.gap('a', 'PAINT', { cols: 100, rows: 30 });
    s.flushPending();
    expect(onDisk('a')).toEqual([
      { data: 'before', geometry: SIZE },
      { data: `${GAP_MARKER}PAINT`, geometry: { cols: 100, rows: 30 } },
    ]);
  });

  it('show emits term.show and appends at the current size', () => {
    const s = make();
    s.append('a', 'out', SIZE);
    s.show('a', 'BANNER');
    expect(shown).toEqual([{ type: 'term.show', data: { sessionId: 'a', data: 'BANNER' } }]);
    s.flushPending();
    expect(onDisk('a')).toEqual([{ data: 'outBANNER', geometry: SIZE }]);
  });

  it('cold replay reads this run’s ring, else the file, and records its tail', () => {
    disk.set(
      scrollbackFileName('a'),
      serializeScrollback({
        version: 2,
        sessionId: 'a',
        segments: [{ data: 'old', geometry: SIZE }],
      }),
    );
    const s = make();
    const replay = s.replayForColdStart('a');
    expect(replay?.data.startsWith('old')).toBe(true);
    expect(replay?.replay).toEqual([{ length: replay?.data.length, geometry: SIZE }]);
    s.flushPending();
    expect(onDisk('a')?.[0].data).toBe(replay?.data);
    expect(make().replayForColdStart('none')).toBeNull();
  });

  it('a view replay is the cold replay, neutralizer included, and records nothing', () => {
    const segments = [{ data: 'old\x1b[?1049h\x1b[?1000h', geometry: SIZE }];
    disk.set(
      scrollbackFileName('a'),
      serializeScrollback({ version: 2, sessionId: 'a', segments }),
    );
    const before = disk.get(scrollbackFileName('a'));
    const s = make();
    const viewed = s.replayForView('a');
    expect(viewed?.data).toBe(coldReplay(segments).data);
    expect(viewed?.data.length).toBeGreaterThan(segments[0].data.length);
    expect(s.replayForView('a')).toEqual(viewed);
    s.flushPending();
    vi.runAllTimers();
    expect(disk.get(scrollbackFileName('a'))).toBe(before);
    expect(shown).toEqual([]);
    expect(make().replayForView('none')).toBeNull();
  });

  it('hydrates the persisted ring before appending adoption output in a fresh instance', async () => {
    const scratch = path.join(os.tmpdir(), 'Codex-scratch');
    fs.mkdirSync(scratch, { recursive: true });
    const dir = fs.mkdtempSync(path.join(scratch, 'server-ring-'));
    const create = () =>
      new ServerScrollback({
        files: diskScrollbackFiles(dir, () => {}),
        emit: (type) => shown.push({ type, data: undefined }),
        sizeOf: () => SIZE,
        recording: () => true,
      });
    try {
      const first = create();
      first.append('a', 'persisted-before-restart', SIZE);
      await first.flushPending();
      const second = create();
      second.gap('a', 'adopted-after-restart', SIZE);
      await second.flushPending();
      const restored = restoreScrollback(
        fs.readFileSync(path.join(dir, scrollbackFileName('a')), 'utf8'),
      );
      expect(restored.kind === 'ok' ? restored.scrollback.segments[0]?.data : null).toBe(
        `persisted-before-restart${GAP_MARKER}adopted-after-restart`,
      );
      expect(shown).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('replays the ring before the launch, and a fresh instance reads the mark from disk', () => {
    const s = make();
    s.append('a', 'run1', SIZE);
    s.launchStarted('a');
    s.append('a', 'run2', SIZE);
    expect(s.replayBeforeLaunch('a')).toEqual({
      data: 'run1',
      replay: [{ length: 4, geometry: SIZE }],
    });
    s.flushPending();
    const after = make();
    after.gap('a', 'PAINT', SIZE);
    expect(after.replayBeforeLaunch('a')?.data).toBe('run1');
    expect(make().replayBeforeLaunch('none')).toBeNull();
  });

  it('flushPending waits for a delayed disk write', async () => {
    let release!: () => void;
    let written = false;
    const files: ScrollbackFiles = {
      read: (name) => disk.get(name),
      write: async (name, blob) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        disk.set(name, blob);
        written = true;
      },
      remove: (name) => {
        disk.delete(name);
      },
    };
    const s = new ServerScrollback({
      files,
      emit: <E extends ServerEvent>(type: E, data: ServerEvents[E]) => shown.push({ type, data }),
      sizeOf: () => size,
      recording: () => recording,
    });
    s.append('a', 'delayed', SIZE);
    const flushing = s.flushPending();
    let completed = false;
    void flushing.then(() => {
      completed = true;
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    release();
    await flushing;
    expect(written).toBe(true);
  });

  it('flushPending propagates disk write failures', async () => {
    const files: ScrollbackFiles = {
      read: (name) => disk.get(name),
      write: async () => {
        throw new Error('disk failed');
      },
      remove: (name) => {
        disk.delete(name);
      },
    };
    const s = new ServerScrollback({
      files,
      emit: <E extends ServerEvent>(type: E, data: ServerEvents[E]) => shown.push({ type, data }),
      sizeOf: () => size,
      recording: () => recording,
    });
    s.append('a', 'fail', SIZE);
    await expect(s.flushPending()).rejects.toThrow('disk failed');
  });

  it('flushPending propagates a debounced write failure that already settled', async () => {
    vi.useFakeTimers();
    const s = new ServerScrollback({
      files: {
        read: () => undefined,
        write: async () => {
          throw new Error('earlier disk failure');
        },
        remove: () => {},
      },
      emit: () => {},
      sizeOf: () => SIZE,
      recording: () => true,
    });
    s.append('a', 'bytes already credited', SIZE);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(s.flushPending()).rejects.toThrow('earlier disk failure');
    vi.useRealTimers();
  });

  it('clears a recovered write failure for just the file that was saved', async () => {
    const broken = new Set([scrollbackFileName('a'), scrollbackFileName('b')]);
    const s = make({
      write(name, blob) {
        if (broken.has(name)) throw new Error(`cannot write ${name}`);
        disk.set(name, blob);
      },
    });
    s.append('a', 'a1', SIZE);
    s.append('b', 'b1', SIZE);
    await expect(s.flushPending()).rejects.toThrow(scrollbackFileName('a'));
    broken.delete(scrollbackFileName('a'));
    s.append('a', 'a2', SIZE);
    await expect(s.flushPending()).rejects.toThrow(scrollbackFileName('b'));
    broken.clear();
    s.append('b', 'b2', SIZE);
    await s.flushPending();
    expect(onDisk('a')).toEqual([{ data: 'a1a2', geometry: SIZE }]);
    expect(onDisk('b')).toEqual([{ data: 'b1b2', geometry: SIZE }]);
  });

  it('retries an idle ring after ENOSPC on the next explicit flush', async () => {
    const write = vi.fn(async (name: string, blob: string) => {
      disk.set(name, blob);
    });
    write.mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    const s = make({ write });
    s.append('a', 'idle output', SIZE);
    await expect(s.flushPending()).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(onDisk('a')).toBeUndefined();
    await s.flushPending();
    expect(write).toHaveBeenCalledTimes(2);
    expect(onDisk('a')).toEqual([{ data: 'idle output', geometry: SIZE }]);
  });

  it('retries at checkpoint cadence while a disk stays full and still fails a flush', async () => {
    const error = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    const write = vi.fn(async () => {
      throw error;
    });
    const s = make({ write });
    s.append('a', 'idle output', SIZE);
    await vi.advanceTimersByTimeAsync(5000);
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4999);
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(write).toHaveBeenCalledTimes(2);
    await expect(s.flushPending()).rejects.toBe(error);
    expect(write).toHaveBeenCalledTimes(3);
    expect(onDisk('a')).toBeUndefined();
  });

  it('retries the last enabled snapshot on stop without writing later disabled output', async () => {
    const write = vi.fn(async (name: string, blob: string) => {
      disk.set(name, blob);
    });
    write.mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
    const s = make({ write });
    s.append('a', 'enabled', SIZE);
    recording = false;
    s.recordingChanged();
    s.append('a', '+disabled', SIZE);
    await vi.advanceTimersByTimeAsync(10000);
    expect(write).toHaveBeenCalledTimes(1);
    await s.flushPending();
    expect(onDisk('a')).toEqual([{ data: 'enabled', geometry: SIZE }]);
  });

  it('writes only the newest pending checkpoint while a file write is stalled', async () => {
    let finishFirst!: () => void;
    const write = vi.fn<(name: string, blob: string) => void | Promise<void>>();
    write.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );
    write.mockImplementation((name, blob) => {
      disk.set(name, blob);
    });
    const s = make({ write });
    for (let i = 0; i < 20; i++) {
      s.append('a', String.fromCharCode(65 + i), SIZE);
      await vi.advanceTimersByTimeAsync(5000);
    }
    finishFirst();
    await s.flushPending();
    expect(write).toHaveBeenCalledTimes(2);
    expect(onDisk('a')).toEqual([{ data: 'ABCDEFGHIJKLMNOPQRST', geometry: SIZE }]);
  });

  it('a file a newer version wrote is never replayed or overwritten', () => {
    const newer = JSON.stringify({ version: 99, sessionId: 'a', segments: [] });
    disk.set(scrollbackFileName('a'), newer);
    const s = make();
    expect(s.replayForColdStart('a')).toBeNull();
    s.append('a', 'x', SIZE);
    s.flushPending();
    s.forget('a');
    expect(disk.get(scrollbackFileName('a'))).toBe(newer);
  });

  it('skips snapshot work while disabled and checkpoints retained output when enabled', async () => {
    recording = false;
    const s = make();
    const snapshot = vi.spyOn(RingBuffer.prototype, 'toRing');
    try {
      s.append('a', 'mem', SIZE);
      await vi.advanceTimersByTimeAsync(10000);
      await s.flushPending();
      expect(snapshot).not.toHaveBeenCalled();
      expect(disk.size).toBe(0);
      recording = true;
      s.recordingChanged();
      await vi.advanceTimersByTimeAsync(5000);
      expect(onDisk('a')).toEqual([{ data: 'mem', geometry: SIZE }]);
    } finally {
      snapshot.mockRestore();
    }
  });

  it('with persistence off the ring is kept in memory but never written', () => {
    recording = false;
    const s = make();
    s.append('a', 'mem', SIZE);
    s.flushPending();
    expect(disk.size).toBe(0);
    expect(s.replayForColdStart('a')?.data.startsWith('mem')).toBe(true);
  });

  it('checkpoints only the output already recorded when persistence switches off', async () => {
    const s = make();
    s.append('a', 'on', SIZE);
    recording = false;
    s.recordingChanged();
    s.append('a', 'off', SIZE);
    await s.flushPending();
    expect(onDisk('a')).toEqual([{ data: 'on', geometry: SIZE }]);
    expect(s.replayForView('a')?.data).toContain('onoff');
  });

  it('forget drops the ring and its file', () => {
    const s = make();
    s.append('a', 'x', SIZE);
    s.flushPending();
    s.forget('a');
    expect(disk.has(scrollbackFileName('a'))).toBe(false);
    expect(s.replayForColdStart('a')).toBeNull();
  });

  it('forget ignores late output and unlinks after an in-flight write', async () => {
    let finishWrite!: () => void;
    const s = make({
      write: (name, blob) =>
        new Promise<void>((resolve) => {
          finishWrite = () => {
            disk.set(name, blob);
            resolve();
          };
        }),
    });
    s.append('a', 'old', SIZE);
    vi.advanceTimersByTime(5000);
    s.forget('a');
    s.append('a', 'late', SIZE);
    expect(s.replayForView('a')).toBeNull();
    finishWrite();
    await s.flushPending();
    expect(onDisk('a')).toBeUndefined();
  });

  it('a same-id launch after forget starts a fresh ring even while unlink is pending', async () => {
    let finishRemove!: () => void;
    const s = make({
      remove: (name) =>
        new Promise<void>((resolve) => {
          finishRemove = () => {
            disk.delete(name);
            resolve();
          };
        }),
    });
    s.append('a', 'old', SIZE);
    await s.flushPending();
    s.forget('a');
    s.launchStarted('a');
    s.append('a', 'new', SIZE);
    const flushed = s.flushPending();
    finishRemove();
    await flushed;
    expect(onDisk('a')).toEqual([{ data: 'new', geometry: SIZE }]);
  });

  it('drops queued old snapshots and saves the newest snapshot after deleting the old file', async () => {
    const actions: string[] = [];
    let finishOld!: () => void;
    const write = vi.fn<(name: string, blob: string) => void | Promise<void>>();
    write.mockImplementationOnce(
      (name, blob) =>
        new Promise<void>((resolve) => {
          finishOld = () => {
            disk.set(name, blob);
            actions.push('old write');
            resolve();
          };
        }),
    );
    write.mockImplementation((name, blob) => {
      disk.set(name, blob);
      actions.push('new write');
    });
    const s = make({
      write,
      remove: (name) => {
        disk.delete(name);
        actions.push('remove');
      },
    });
    s.append('a', 'old', SIZE);
    await vi.advanceTimersByTimeAsync(5000);
    s.append('a', '-queued', SIZE);
    await vi.advanceTimersByTimeAsync(5000);
    s.forget('a');
    s.launchStarted('a');
    s.append('a', 'new', SIZE);
    await vi.advanceTimersByTimeAsync(5000);
    s.append('a', '-latest', SIZE);
    finishOld();
    await s.flushPending();
    expect(actions).toEqual(['old write', 'remove', 'new write']);
    expect(onDisk('a')).toEqual([{ data: 'new-latest', geometry: SIZE }]);
  });
});

describe('reading a ring that is only on disk, as a search does', () => {
  function saved() {
    const before = make();
    before.append('a', 'history', SIZE);
    before.flushPending();
    const read = vi.fn((name: string) => disk.get(name));
    const write = vi.fn((name: string, blob: string) => void disk.set(name, blob));
    return { s: make({ read, write }), read, write };
  }

  it('reads the file only when the lines are asked for, and keeps and writes nothing', async () => {
    const { s, read, write } = saved();
    const first = s.read('a');
    expect(read).not.toHaveBeenCalled();
    expect(first?.segments()).toEqual([{ data: 'history', geometry: SIZE }]);
    expect(s.read('a')?.version).toBe(first?.version);
    expect(read).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    await s.flushPending();
    expect(write).not.toHaveBeenCalled();
    // Nothing was kept: the next one asks the disk again.
    s.read('a')?.segments();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('opens and saves the session afterwards as before', () => {
    const { s } = saved();
    s.read('a')?.segments();
    expect(s.replayForView('a')?.data).toContain('history');
    expect(s.read('a')?.version).not.toContain('file');
    s.append('a', ' more', SIZE);
    vi.runAllTimers();
    expect(onDisk('a')).toEqual([{ data: 'history more', geometry: SIZE }]);
  });
});

describe('a saved file that names no launch', () => {
  it('counts for no launch, also after this run has saved it again', async () => {
    const data = 'old';
    disk.set(
      scrollbackFileName('a'),
      serializeScrollback({ version: 2, sessionId: 'a', segments: [{ data }], beforeLaunch: 0 }),
    );
    const s = make();
    const text = (from: ServerScrollback) =>
      from
        .read('a', 'launch', 1)
        ?.segments()
        .map((segment) => segment.data)
        .join('');
    expect(text(s)).toBe('');
    s.append('a', 'live', SIZE);
    expect(text(s)).toBe('live');
    await s.flushPending();
    expect(disk.get(scrollbackFileName('a'))).not.toContain('launchGeneration');
    expect(text(make())).toBe('');
  });
});
