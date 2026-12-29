import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SizeViewer } from '../../../packages/workspace/contracts/terminal-size';
import { createSizeArbiter } from './size-owner';

const APP = { kind: 'app' } as const;
const LINK = { kind: 'link', machineId: 'mac', viewId: 'v1' } as const;
const SMALL = { cols: 80, rows: 24 };
const LARGE = { cols: 120, rows: 40 };
const WIDE = { cols: 140, rows: 40 };

function rig() {
  const events: [string, ...unknown[]][] = [];
  let size = SMALL;
  const h = createSizeArbiter({
    announce: (_id, grid, owner) => events.push(['announce', grid, owner]),
    apply: (_id, grid) => {
      events.push(['apply', grid]);
      size = grid;
    },
    currentSize: () => size,
    now: Date.now,
    after(fn, ms) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
  const report = (viewer: SizeViewer, grid = LARGE, claim = false) =>
    h.report('s', viewer, { size: grid, claim });
  return { events, h, report };
}

describe('size owner', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a claim takes the size and announces before applying', () => {
    const { events, h, report } = rig();
    report(LINK, LARGE, true);
    expect(events).toEqual([
      ['announce', LARGE, LINK],
      ['apply', LARGE],
    ]);
    expect(h.ownerOf('s')).toEqual(LINK);
  });

  it('a plain resize from a non-owner leaves the PTY alone', () => {
    const { events, report } = rig();
    report(LINK, LARGE, true);
    events.length = 0;
    report(APP, SMALL);
    expect(events).toEqual([['announce', LARGE, LINK]]);
  });

  it('a plain resize from the owner applies', () => {
    const { events, report } = rig();
    report(LINK, LARGE, true);
    events.length = 0;
    report({ ...LINK }, SMALL);
    expect(events).toEqual([
      ['announce', SMALL, LINK],
      ['apply', SMALL],
    ]);
  });

  it('the first window to show an unowned session adopts it', () => {
    const { events, h, report } = rig();
    h.viewing('s', APP);
    report(APP);
    expect(events).toEqual([
      ['announce', LARGE, APP],
      ['apply', LARGE],
    ]);
  });

  it('a plain resize leaves an unowned grid alone when another viewer is present', () => {
    const { events, h, report } = rig();
    h.viewing('s', LINK);
    report(APP);
    expect(events).toEqual([['announce', SMALL, null]]);
  });

  it('two windows claiming in turn change the size at most every 500 ms, ending on the last', () => {
    const { events, h, report } = rig();
    report(APP, SMALL, true);
    vi.advanceTimersByTime(100);
    report(LINK, LARGE, true);
    vi.advanceTimersByTime(100);
    report(LINK, WIDE, true);
    vi.advanceTimersByTime(299);
    expect(events.filter(([kind]) => kind === 'apply')).toEqual([['apply', SMALL]]);
    vi.advanceTimersByTime(1);
    expect(events.filter(([kind]) => kind === 'apply')).toEqual([
      ['apply', SMALL],
      ['apply', WIDE],
    ]);
    expect(h.ownerOf('s')).toEqual(LINK);
  });

  it('a claim by the current owner applies immediately and supersedes a waiting claim', () => {
    const { events, h, report } = rig();
    report(APP, SMALL, true);
    report(LINK, LARGE, true);
    events.length = 0;
    report(APP, WIDE, true);
    expect(events).toEqual([
      ['announce', WIDE, APP],
      ['apply', WIDE],
    ]);
    vi.runAllTimers();
    expect(h.ownerOf('s')).toEqual(APP);
  });

  it('an owner that leaves keeps the size', () => {
    const { events, h, report } = rig();
    report(LINK, LARGE, true);
    events.length = 0;
    h.leftEverywhere((viewer) => viewer.kind === 'link');
    expect(h.ownerOf('s')).toBeNull();
    expect(events).toEqual([['announce', LARGE, null]]);
  });

  it('a viewer that leaves during the wait drops its held claim', () => {
    const { events, h, report } = rig();
    report(APP, SMALL, true);
    report(LINK, LARGE, true);
    h.left('s', { ...LINK });
    vi.runAllTimers();
    expect(events.filter(([kind]) => kind === 'apply')).toEqual([['apply', SMALL]]);
  });

  it.each(['forget', 'stop'] as const)('%s cancels timers', (method) => {
    const { h, report } = rig();
    report(APP, SMALL, true);
    report(LINK, LARGE, true);
    expect(vi.getTimerCount()).toBe(1);
    h[method]('s');
    expect(vi.getTimerCount()).toBe(0);
    expect(h.ownerOf('s')).toBeNull();
  });

  describe('a size that is lent', () => {
    it('is followed by the window that owns the size, which gets its own back', () => {
      const { events, h, report } = rig();
      report(APP, SMALL, true);
      events.length = 0;
      const giveBack = h.lend('s', LARGE);
      expect(h.ownerOf('s')).toBeNull();
      // A second one would not know what to give back.
      expect(h.lend('s', WIDE)).toBeUndefined();
      giveBack?.();
      giveBack?.();
      expect(events).toEqual([
        ['announce', LARGE, null],
        ['apply', LARGE],
        ['announce', SMALL, APP],
        ['apply', SMALL],
      ]);
      expect(h.ownerOf('s')).toEqual(APP);
    });

    it('ends when a viewer sets a size, which then stays', () => {
      const { events, h, report } = rig();
      report(APP, SMALL, true);
      const giveBack = h.lend('s', LARGE);
      report(APP, WIDE);
      events.length = 0;
      giveBack?.();
      expect(events).toEqual([]);
      expect(h.lend('s', LARGE)).toBeDefined();
    });

    it('ends at once for a claim that has to wait', () => {
      const { events, h, report } = rig();
      report(LINK, SMALL, true);
      h.lend('s', LARGE);
      events.length = 0;
      report(APP, WIDE, true);
      expect(events.filter(([what]) => what === 'apply')).toEqual([['apply', SMALL]]);
      vi.advanceTimersByTime(500);
      expect(events.at(-1)).toEqual(['apply', WIDE]);
    });

    it('is not given back to a session that is gone', () => {
      const { events, h, report } = rig();
      report(APP, SMALL, true);
      const giveBack = h.lend('s', LARGE);
      h.forget('s');
      events.length = 0;
      giveBack?.();
      expect(events).toEqual([]);
    });
  });
});
