/**
 * Pure, browser-safe undo/redo stack for file-explorer operations. No node:* imports.
 * Deletions are intentionally OUT OF SCOPE for v1 (not undoable here).
 */

export type FsOp =
  | { kind: 'create'; path: string; isDir: boolean }
  | { kind: 'rename'; from: string; to: string }
  | { kind: 'move'; from: string; to: string }
  | { kind: 'copy'; from: string; to: string };

/**
 * An undo/redo step as pure data, so the mapping to bridge fns lives in app.tsx and this
 * module stays free of bridge imports.
 */
export type InverseAction =
  | { call: 'mutate'; req: { op: 'createFile' | 'createDir' | 'remove'; path: string } }
  | { call: 'mutate'; req: { op: 'rename'; from: string; to: string } }
  | { call: 'move'; from: string; to: string }
  | { call: 'copy'; from: string; to: string };

export interface FsUndoState {
  undo: FsOp[];
  redo: FsOp[];
}

const MAX_UNDO = 50;

/** Parent directory of a path (handles both / and \ separators). */
function parentDir(p: string): string {
  const stripped = p.replace(/[\\/]+$/, '');
  const lastSep = Math.max(stripped.lastIndexOf('/'), stripped.lastIndexOf('\\'));
  if (lastSep <= 0) return stripped; // root or bare name → return as-is
  return stripped.slice(0, lastSep);
}

/** Returns the bridge calls needed to UNDO `op`. */
export function invert(op: FsOp): InverseAction[] {
  switch (op.kind) {
    case 'create':
      return [{ call: 'mutate', req: { op: 'remove', path: op.path } }];
    case 'rename':
      return [{ call: 'mutate', req: { op: 'rename', from: op.to, to: op.from } }];
    case 'move':
      return [{ call: 'move', from: op.to, to: op.from }];
    case 'copy':
      return [{ call: 'mutate', req: { op: 'remove', path: op.to } }];
  }
}

/** Returns the bridge calls needed to RE-APPLY (redo) `op`. */
export function redoActions(op: FsOp): InverseAction[] {
  switch (op.kind) {
    case 'create':
      return [
        {
          call: 'mutate',
          req: { op: op.isDir ? 'createDir' : 'createFile', path: op.path },
        },
      ];
    case 'rename':
      return [{ call: 'mutate', req: { op: 'rename', from: op.from, to: op.to } }];
    case 'move':
      return [{ call: 'move', from: op.from, to: op.to }];
    case 'copy':
      return [{ call: 'copy', from: op.from, to: op.to }];
  }
}

/**
 * Directory paths that must be refreshed after applying or undoing `op` (a move touches
 * BOTH source and destination parents).
 */
export function affectedDirs(op: FsOp): string[] {
  switch (op.kind) {
    case 'create':
      return [parentDir(op.path)];
    case 'rename':
      return [parentDir(op.to)];
    case 'move': {
      const fromDir = parentDir(op.from);
      const toDir = parentDir(op.to);
      return fromDir === toDir ? [fromDir] : [fromDir, toDir];
    }
    case 'copy':
      return [parentDir(op.to)];
  }
}

/** Push a new op onto the undo stack and clear redo, capped at MAX_UNDO (oldest evicted). */
export function pushOp(state: FsUndoState, op: FsOp): FsUndoState {
  const next = [...state.undo, op];
  if (next.length > MAX_UNDO) next.splice(0, next.length - MAX_UNDO);
  return { undo: next, redo: [] };
}

/** Move the top undo entry to the redo stack (op is undefined when undo is empty). */
export function applyUndo(state: FsUndoState): { state: FsUndoState; op: FsOp | undefined } {
  if (state.undo.length === 0) return { state, op: undefined };
  const undo = state.undo.slice();
  // length > 0 is guaranteed by the guard above, so pop() is always defined.
  const op: FsOp = undo.pop() as FsOp;
  return { state: { undo, redo: [op, ...state.redo] }, op };
}

/** Move the top redo entry back to the undo stack (op is undefined when redo is empty). */
export function applyRedo(state: FsUndoState): { state: FsUndoState; op: FsOp | undefined } {
  if (state.redo.length === 0) return { state, op: undefined };
  const redo = state.redo.slice();
  // length > 0 is guaranteed by the guard above, so shift() is always defined.
  const op: FsOp = redo.shift() as FsOp;
  return { state: { undo: [...state.undo, op], redo }, op };
}

/**
 * The window's file operations that can be undone. Undo and redo run one at a time: a second press would find the
 * same operation while the first is still under way. Each changes the list as it is when it is done, which may
 * have got another operation meanwhile.
 */
export function createUndoHistory(d: {
  /** False when it failed, which the person has been told. When it throws, `failed` tells them. */
  run(actions: InverseAction[]): Promise<boolean>;
  failed(error: unknown): void;
  done(op: FsOp): void;
  nothingTo(what: 'undo' | 'redo'): void;
  /** Whether there is something to undo and to redo now. */
  changed(can: { undo: boolean; redo: boolean }): void;
}) {
  let state: FsUndoState = { undo: [], redo: [] };
  let last = Promise.resolve();
  function become(next: FsUndoState) {
    state = next;
    d.changed({ undo: next.undo.length > 0, redo: next.redo.length > 0 });
  }
  async function step(what: 'undo' | 'redo') {
    const { op } = what === 'undo' ? applyUndo(state) : applyRedo(state);
    if (!op) return d.nothingTo(what);
    const before = state;
    let ok = false;
    try {
      ok = await d.run(what === 'undo' ? invert(op) : redoActions(op));
    } catch (error) {
      d.failed(error);
    }
    const without = (ops: FsOp[]) => ops.filter((one) => one !== op);
    const undo = without(state.undo);
    const redo = without(state.redo);
    // One that failed is not tried again. A new operation ends what could be redone.
    if (ok && what === 'redo') undo.push(op);
    else if (ok && state === before) redo.unshift(op);
    become({ undo, redo });
    if (ok) d.done(op);
  }
  const next = (what: 'undo' | 'redo') => {
    const mine = last.then(() => step(what));
    // The next one runs also after one that threw.
    last = mine.catch(() => {});
    return mine;
  };
  return {
    record(op: FsOp) {
      become(pushOp(state, op));
    },
    undo: () => next('undo'),
    redo: () => next('redo'),
  };
}
