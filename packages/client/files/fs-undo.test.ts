import { describe, expect, it, vi } from 'vitest';
import {
  affectedDirs,
  applyRedo,
  applyUndo,
  createUndoHistory,
  type FsOp,
  type FsUndoState,
  invert,
  pushOp,
  redoActions,
} from './fs-undo';

// ---- invert() ----

describe('invert — undo actions for each op kind', () => {
  it('create → remove(path)', () => {
    const op: FsOp = { kind: 'create', path: '/proj/src/foo.ts', isDir: false };
    expect(invert(op)).toEqual([
      { call: 'mutate', req: { op: 'remove', path: '/proj/src/foo.ts' } },
    ]);
  });

  it('create dir → remove(path)', () => {
    const op: FsOp = { kind: 'create', path: '/proj/src/utils', isDir: true };
    expect(invert(op)).toEqual([
      { call: 'mutate', req: { op: 'remove', path: '/proj/src/utils' } },
    ]);
  });

  it('rename → rename(to, from)', () => {
    const op: FsOp = { kind: 'rename', from: '/proj/old.ts', to: '/proj/new.ts' };
    expect(invert(op)).toEqual([
      { call: 'mutate', req: { op: 'rename', from: '/proj/new.ts', to: '/proj/old.ts' } },
    ]);
  });

  it('move → move(to, from)', () => {
    const op: FsOp = { kind: 'move', from: '/proj/src/a.ts', to: '/proj/lib/a.ts' };
    expect(invert(op)).toEqual([{ call: 'move', from: '/proj/lib/a.ts', to: '/proj/src/a.ts' }]);
  });

  it('copy → remove(to)', () => {
    const op: FsOp = { kind: 'copy', from: '/proj/src/a.ts', to: '/proj/lib/a.ts' };
    expect(invert(op)).toEqual([{ call: 'mutate', req: { op: 'remove', path: '/proj/lib/a.ts' } }]);
  });
});

// ---- redoActions() ----

describe('redoActions — re-apply actions for each op kind', () => {
  it('create file → createFile(path)', () => {
    const op: FsOp = { kind: 'create', path: '/proj/src/foo.ts', isDir: false };
    expect(redoActions(op)).toEqual([
      { call: 'mutate', req: { op: 'createFile', path: '/proj/src/foo.ts' } },
    ]);
  });

  it('create dir → createDir(path)', () => {
    const op: FsOp = { kind: 'create', path: '/proj/src/utils', isDir: true };
    expect(redoActions(op)).toEqual([
      { call: 'mutate', req: { op: 'createDir', path: '/proj/src/utils' } },
    ]);
  });

  it('rename → rename(from, to)', () => {
    const op: FsOp = { kind: 'rename', from: '/proj/old.ts', to: '/proj/new.ts' };
    expect(redoActions(op)).toEqual([
      { call: 'mutate', req: { op: 'rename', from: '/proj/old.ts', to: '/proj/new.ts' } },
    ]);
  });

  it('move → move(from, to)', () => {
    const op: FsOp = { kind: 'move', from: '/proj/src/a.ts', to: '/proj/lib/a.ts' };
    expect(redoActions(op)).toEqual([
      { call: 'move', from: '/proj/src/a.ts', to: '/proj/lib/a.ts' },
    ]);
  });

  it('copy → copy(from, to)', () => {
    const op: FsOp = { kind: 'copy', from: '/proj/src/a.ts', to: '/proj/lib/a.ts' };
    expect(redoActions(op)).toEqual([
      { call: 'copy', from: '/proj/src/a.ts', to: '/proj/lib/a.ts' },
    ]);
  });
});

// ---- affectedDirs() ----

describe('affectedDirs — POSIX paths', () => {
  it('create → parent of created path', () => {
    const op: FsOp = { kind: 'create', path: '/proj/src/foo.ts', isDir: false };
    expect(affectedDirs(op)).toEqual(['/proj/src']);
  });

  it('rename → parent of target (to) path', () => {
    const op: FsOp = { kind: 'rename', from: '/proj/src/old.ts', to: '/proj/src/new.ts' };
    expect(affectedDirs(op)).toEqual(['/proj/src']);
  });

  it('move with different parent dirs → both parents', () => {
    const op: FsOp = { kind: 'move', from: '/proj/src/a.ts', to: '/proj/lib/a.ts' };
    expect(affectedDirs(op)).toEqual(['/proj/src', '/proj/lib']);
  });

  it('move within the same dir → only one parent', () => {
    const op: FsOp = { kind: 'move', from: '/proj/src/a.ts', to: '/proj/src/b.ts' };
    expect(affectedDirs(op)).toEqual(['/proj/src']);
  });

  it('copy → parent of destination', () => {
    const op: FsOp = { kind: 'copy', from: '/proj/src/a.ts', to: '/proj/lib/a.ts' };
    expect(affectedDirs(op)).toEqual(['/proj/lib']);
  });
});

describe('affectedDirs — Windows paths (backslash)', () => {
  it('create on Windows path', () => {
    const op: FsOp = {
      kind: 'create',
      path: 'C:\\Users\\dev\\proj\\src\\foo.ts',
      isDir: false,
    };
    expect(affectedDirs(op)).toEqual(['C:\\Users\\dev\\proj\\src']);
  });

  it('move Windows paths different dirs', () => {
    const op: FsOp = {
      kind: 'move',
      from: 'C:\\proj\\src\\a.ts',
      to: 'C:\\proj\\lib\\a.ts',
    };
    expect(affectedDirs(op)).toEqual(['C:\\proj\\src', 'C:\\proj\\lib']);
  });

  it('rename Windows path', () => {
    const op: FsOp = {
      kind: 'rename',
      from: 'C:\\proj\\src\\old.ts',
      to: 'C:\\proj\\src\\new.ts',
    };
    expect(affectedDirs(op)).toEqual(['C:\\proj\\src']);
  });
});

// ---- pushOp() ----

describe('pushOp — stack behaviour', () => {
  const empty: FsUndoState = { undo: [], redo: [] };

  it('push adds to undo stack', () => {
    const op: FsOp = { kind: 'create', path: '/a.ts', isDir: false };
    const s = pushOp(empty, op);
    expect(s.undo).toHaveLength(1);
    expect(s.undo[0]).toBe(op);
  });

  it('push clears the redo stack', () => {
    const op1: FsOp = { kind: 'create', path: '/a.ts', isDir: false };
    const op2: FsOp = { kind: 'create', path: '/b.ts', isDir: false };
    const withRedo: FsUndoState = { undo: [op1], redo: [op2] };
    const s = pushOp(withRedo, op1);
    expect(s.redo).toHaveLength(0);
  });

  it('caps undo stack at 50 entries (oldest evicted)', () => {
    let s = empty;
    for (let i = 0; i < 55; i++) {
      const op: FsOp = { kind: 'create', path: `/f${i}.ts`, isDir: false };
      s = pushOp(s, op);
    }
    expect(s.undo).toHaveLength(50);
    // The first 5 (f0-f4) were evicted; f5 should be the oldest remaining.
    expect((s.undo[0] as Extract<FsOp, { kind: 'create' }>).path).toBe('/f5.ts');
  });
});

// ---- applyUndo() / applyRedo() ----

describe('applyUndo — moves top entry from undo to redo', () => {
  it('moves the top op from undo to redo', () => {
    const op1: FsOp = { kind: 'create', path: '/a.ts', isDir: false };
    const op2: FsOp = { kind: 'create', path: '/b.ts', isDir: false };
    const s: FsUndoState = { undo: [op1, op2], redo: [] };
    const { state, op } = applyUndo(s);
    expect(op).toBe(op2);
    expect(state.undo).toEqual([op1]);
    expect(state.redo).toEqual([op2]);
  });

  it('returns undefined op when undo stack is empty', () => {
    const { state, op } = applyUndo({ undo: [], redo: [] });
    expect(op).toBeUndefined();
    expect(state.undo).toHaveLength(0);
  });

  it('prepends to existing redo stack', () => {
    const op1: FsOp = { kind: 'create', path: '/a.ts', isDir: false };
    const op2: FsOp = { kind: 'create', path: '/b.ts', isDir: false };
    const op3: FsOp = { kind: 'create', path: '/c.ts', isDir: false };
    const s: FsUndoState = { undo: [op1, op2], redo: [op3] };
    const { state } = applyUndo(s);
    expect(state.redo).toEqual([op2, op3]);
  });
});

describe('applyRedo — moves top entry from redo to undo', () => {
  it('moves the first redo entry back to undo', () => {
    const op1: FsOp = { kind: 'create', path: '/a.ts', isDir: false };
    const op2: FsOp = { kind: 'create', path: '/b.ts', isDir: false };
    const s: FsUndoState = { undo: [op1], redo: [op2] };
    const { state, op } = applyRedo(s);
    expect(op).toBe(op2);
    expect(state.undo).toEqual([op1, op2]);
    expect(state.redo).toHaveLength(0);
  });

  it('returns undefined op when redo stack is empty', () => {
    const { state, op } = applyRedo({ undo: [], redo: [] });
    expect(op).toBeUndefined();
    expect(state.redo).toHaveLength(0);
  });
});

describe('undo/redo round-trip', () => {
  it('push → undo → redo restores original state', () => {
    const op: FsOp = { kind: 'rename', from: '/a.ts', to: '/b.ts' };
    let s = pushOp({ undo: [], redo: [] }, op);
    expect(s.undo).toHaveLength(1);

    const undoResult = applyUndo(s);
    s = undoResult.state;
    expect(s.undo).toHaveLength(0);
    expect(s.redo).toHaveLength(1);

    const redoResult = applyRedo(s);
    s = redoResult.state;
    expect(s.undo).toHaveLength(1);
    expect(s.redo).toHaveLength(0);
  });
});

describe('undo and redo while one is still under way', () => {
  const made = (path: string): FsOp => ({ kind: 'create', path, isDir: false });
  function history() {
    const running: { path: string; end(ok: boolean): void; fail(error: Error): void }[] = [];
    const failed = vi.fn();
    const nothingTo = vi.fn();
    const changed = vi.fn();
    const all = createUndoHistory({
      run: ([action]) =>
        new Promise((end, fail) => {
          if (action.call === 'mutate' && 'path' in action.req)
            running.push({ path: action.req.path, end, fail });
        }),
      failed,
      done: vi.fn(),
      nothingTo,
      changed,
    });
    const settled = () => new Promise((done) => setTimeout(done));
    return { ...all, running, failed, nothingTo, changed, settled };
  }
  it('one whose machine is away is told, and leaves the way to the one before it', async () => {
    const h = history();
    h.record(made('/here'));
    h.record(made('/away'));
    const first = h.undo();
    await h.settled();
    h.running[0].fail(Error('The machine is offline'));
    await first;
    expect(h.failed).toHaveBeenCalledExactlyOnceWith(Error('The machine is offline'));
    void h.undo();
    await h.settled();
    expect(h.running.map(({ path }) => path)).toEqual(['/away', '/here']);
  });
  it('two quick presses undo two operations, one after the other', async () => {
    const h = history();
    h.record(made('/a'));
    h.record(made('/b'));
    void h.undo();
    void h.undo();
    await h.settled();
    expect(h.running.map(({ path }) => path)).toEqual(['/b']);
    h.running[0].end(true);
    await h.settled();
    expect(h.running.map(({ path }) => path)).toEqual(['/b', '/a']);
  });
  it('keeps an operation that was done during an undo', async () => {
    const h = history();
    h.record(made('/a'));
    void h.undo();
    await h.settled();
    h.record(made('/new'));
    h.running[0].end(true);
    void h.undo();
    await h.settled();
    expect(h.running.map(({ path }) => path)).toEqual(['/a', '/new']);
  });
  it('does not try one again that failed', async () => {
    const h = history();
    h.record(made('/a'));
    void h.undo();
    await h.settled();
    h.running[0].end(false);
    await h.undo();
    await h.redo();
    expect(h.nothingTo.mock.calls).toEqual([['undo'], ['redo']]);
    expect(h.running).toHaveLength(1);
  });
  it('redoes what was undone, in order', async () => {
    const h = history();
    h.record(made('/a'));
    void h.undo();
    void h.redo();
    void h.undo();
    for (let i = 0; i < 3; i++) {
      await h.settled();
      h.running[i].end(true);
    }
    expect(h.running.map(({ path }) => path)).toEqual(['/a', '/a', '/a']);
    expect(h.nothingTo).not.toHaveBeenCalled();
    await h.settled();
    expect(h.changed).toHaveBeenLastCalledWith({ undo: false, redo: true });
  });
});

it('goes on undoing after a step that threw', async () => {
  const run = vi.fn(async () => true);
  const done = vi.fn().mockImplementationOnce(() => {
    throw Error('broken');
  });
  const history = createUndoHistory({
    run,
    done,
    failed() {},
    nothingTo() {},
    changed() {},
  });
  history.record({ kind: 'create', path: '/a', isDir: false });
  history.record({ kind: 'create', path: '/b', isDir: false });
  await expect(history.undo()).rejects.toThrow('broken');
  await history.undo();
  expect(run).toHaveBeenCalledTimes(2);
});
