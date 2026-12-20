import { describe, expect, it } from 'vitest';
import type { PersistedDoc } from '../../src/protocol';
import { createRestoreGate } from '../../webview/restore-gate';

const doc = (path: string): PersistedDoc => ({ kind: 'file', path, sessionId: 's1' });

describe('createRestoreGate', () => {
  it('restores the first answer once', () => {
    const gate = createRestoreGate();
    gate.answer([doc('a.txt')]);
    expect(gate.hasPending()).toBe(true);
    expect(gate.take()).toEqual([doc('a.txt')]);
    expect(gate.hasPending()).toBe(false);
    expect(gate.take()).toBeNull();
  });

  it('after a load that had nothing to restore, a later answer does not replace the open tabs', () => {
    const gate = createRestoreGate();
    gate.answer([]);
    expect(gate.hasPending()).toBe(false);
    // What this load saved since, sent back when `ready` is posted again.
    gate.answer([doc('opened-since.txt')]);
    expect(gate.hasPending()).toBe(false);
    expect(gate.take()).toBeNull();
  });

  it('after a restore, a later answer is ignored', () => {
    const gate = createRestoreGate();
    gate.answer([doc('a.txt')]);
    gate.take();
    gate.answer([doc('b.txt')]);
    expect(gate.take()).toBeNull();
  });

  it('a later answer that arrives before the first is applied does not replace it', () => {
    const gate = createRestoreGate();
    gate.answer([doc('a.txt')]);
    gate.answer([doc('b.txt')]);
    expect(gate.take()).toEqual([doc('a.txt')]);
  });

  it('a renderer reload starts a new gate, which restores again', () => {
    const first = createRestoreGate();
    first.answer([doc('a.txt')]);
    first.take();

    const reloaded = createRestoreGate();
    reloaded.answer([doc('a.txt'), doc('b.txt')]);
    expect(reloaded.take()).toEqual([doc('a.txt'), doc('b.txt')]);
  });
});
