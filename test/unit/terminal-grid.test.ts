import { describe, expect, it, vi } from 'vitest';
import { createSizeArbiter } from '../../server/runtime/size-owner';
import type { TermGeometry } from '../../src/protocol';
import { applyTerminalGrid, finishTerminalReplay } from '../../webview/components/terminal-pane';
import {
  createGridView,
  followGridBottom,
  legacyOwner,
  mirrorLayout,
} from '../../webview/terminal-grid';
import { createPtySizeSync } from '../../webview/terminal-size';

const OWN = { cols: 120, rows: 40 };
const GRID = { cols: 200, rows: 60 };
const YOU = { owner: 'you', name: null } as const;
const OTHER = { owner: 'other', name: 'Mac' } as const;

function rig(initialOwner = OTHER as typeof OTHER | typeof YOU) {
  let visible = true;
  let onScreen = true;
  const events: [string, ...unknown[]][] = [];
  const term = {
    ...GRID,
    options: { fontSize: 14 },
    resize(cols: number, rows: number) {
      term.cols = cols;
      term.rows = rows;
    },
  };
  const fit = {
    proposeDimensions: vi.fn((): TermGeometry | undefined => {
      events.push(['propose', term.options.fontSize]);
      return OWN;
    }),
    fit: vi.fn(() => {
      events.push(['fit', term.options.fontSize]);
      term.resize(OWN.cols, OWN.rows);
    }),
  };
  const onChange = vi.fn();
  const view = createGridView({
    term,
    fit,
    visible: () => visible,
    onScreen: () => onScreen,
    chosenFontSize: () => 14,
    initialOwner,
    report: (size, claim) => events.push(['report', size, claim]),
    send: (data) => events.push(['send', data]),
    onChange,
  });
  return {
    view,
    term,
    fit,
    events,
    onChange,
    setOnScreen: (value: boolean) => {
      onScreen = value;
    },
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
    },
  };
}

it('starts a tall mirror at the bottom and follows growth only at the bottom', () => {
  const viewport = {
    scrollTop: 0,
    scrollHeight: 432,
    clientHeight: 320,
    classList: { contains: () => true },
  };
  const update = followGridBottom(viewport);
  update();
  expect(viewport.scrollTop).toBe(112);
  viewport.scrollHeight = 480;
  update();
  expect(viewport.scrollTop).toBe(160);
  viewport.scrollTop = 0;
  viewport.scrollHeight = 528;
  update();
  expect(viewport.scrollTop).toBe(0);
  viewport.scrollTop = 208;
  viewport.clientHeight = 280;
  update();
  expect(viewport.scrollTop).toBe(248);
});

it('leaves an owning viewport alone and pins the grid when it becomes a mirror', () => {
  let mirror = false;
  const viewport = {
    scrollTop: 0,
    scrollHeight: 432,
    clientHeight: 320,
    classList: { contains: () => mirror },
  };
  const update = followGridBottom(viewport);
  update();
  expect(viewport.scrollTop).toBe(0);
  mirror = true;
  update();
  expect(viewport.scrollTop).toBe(112);
});

it.each([
  [{ cols: 80, rows: 24 }, OWN, 14, false],
  [OWN, { cols: 100, rows: 40 }, 11.5, false],
  [GRID, { cols: 80, rows: 40 }, 9.8, true],
  [{ cols: 80, rows: 80 }, OWN, 9.8, false],
] as const)('sizes a mirror for %j in %j', (grid, own, fontSize, scrollX) => {
  expect(mirrorLayout({ grid, own, fontSize: 14 })).toEqual({ fontSize, scrollX });
});

it.each(['a', '\x1b[200~two lines\n\x1b[201~'])(
  'typing or pasting in a mirror claims before sending %j',
  (data) => {
    const { view, events } = rig();
    view.input(data);
    expect(events).toEqual([
      ['propose', 14],
      ['report', OWN, true],
      ['send', data],
    ]);
  },
);

it.each(['\x1b[I', '\x1b[<0;1;1M', '\x1b[4;2R'])('a terminal report only sends %j', (data) => {
  const { view, events } = rig();
  view.input(data);
  expect(events).toEqual([['send', data]]);
});

it('typing as owner only sends', () => {
  const { view, events } = rig(YOU);
  view.input('a');
  expect(events).toEqual([['send', 'a']]);
});

it('a mirror takes the exact grid and reports nothing on refit', () => {
  const { view, term, events, onChange } = rig();
  view.apply({ cols: 220, rows: 62 }, OTHER);
  view.refit();
  expect([term.cols, term.rows, term.options.fontSize]).toEqual([220, 62, 9.8]);
  expect(onChange).toHaveBeenLastCalledWith({ owner: OTHER, scrollX: true });
  expect(events.filter(([kind]) => kind === 'report')).toEqual([]);
});

it('an owner refit reports without a claim', () => {
  const { view, events } = rig(YOU);
  expect(view.refit()).toBe(true);
  expect(events).toEqual([
    ['propose', 14],
    ['fit', 14],
    ['report', OWN, false],
  ]);
});

it('does not report a fit before cell measurements are ready', () => {
  const { view, fit, events } = rig(YOU);
  fit.proposeDimensions.mockReturnValueOnce(undefined);
  expect(view.refit()).toBe(false);
  expect(events).toEqual([]);
});

it('claim restores the chosen font size before fitting', () => {
  const { view, term, events } = rig();
  view.apply(GRID, OTHER);
  expect(term.options.fontSize).toBeLessThan(14);
  events.length = 0;
  view.claim();
  expect(events).toEqual([
    ['propose', 14],
    ['report', OWN, true],
  ]);
});

it('a hidden pane lays out when shown without fitting or claiming while hidden', () => {
  const { view, hide, show, fit, term, events } = rig();
  hide();
  view.apply({ cols: 220, rows: 62 }, OTHER);
  view.refit();
  view.claim();
  expect(events).toEqual([]);
  expect(fit.proposeDimensions).not.toHaveBeenCalled();
  expect([term.cols, term.rows]).toEqual([220, 62]);
  show();
  view.refit();
  expect([term.cols, term.rows]).toEqual([220, 62]);
});

it('reads a legacy peer as yours only while the grid matches the last claim', () => {
  expect(legacyOwner(OWN, { ...OWN }, 'Mac')).toEqual(YOU);
  expect(legacyOwner(GRID, OWN, 'Mac')).toEqual(OTHER);
  expect(legacyOwner(GRID, null, 'Mac')).toEqual(OTHER);
});

it('a size that arrives during a replay is applied when the replay ends', () => {
  const { view, term } = rig(YOU);
  const replay = { active: true, resyncDue: false };
  term.resize(80, 24);
  applyTerminalGrid(replay, { type: 'term:size', sessionId: 's', size: OWN, owner: OTHER }, view);
  applyTerminalGrid(replay, { type: 'term:size', sessionId: 's', size: GRID, owner: OTHER }, view);
  expect([term.cols, term.rows]).toEqual([80, 24]);
  expect(finishTerminalReplay(replay, view)).toBe(true);
  expect([term.cols, term.rows]).toEqual([GRID.cols, GRID.rows]);
  expect(finishTerminalReplay(replay, view)).toBe(false);
});

describe('grid, PTY sizing gate and ownership together', () => {
  function wired() {
    const id = 's';
    const app = { kind: 'app' } as const;
    const link = { kind: 'link', machineId: 'mac', viewId: 'v1' } as const;
    let pty = OWN;
    let rows = OWN.rows;
    const applied: TermGeometry[] = [];
    let connected = true;
    const term = {
      ...OWN,
      options: { fontSize: 14 },
      resize(cols: number, height: number) {
        term.cols = cols;
        term.rows = height;
      },
    };
    let now = 0;
    const arbiter = createSizeArbiter({
      apply: (_id, size) => {
        pty = size;
        applied.push(size);
      },
      announce: (_id, size, owner) => {
        rows = owner?.kind === 'app' ? OWN.rows : OWN.rows - 2;
        if (
          view.apply(
            size,
            owner?.kind === 'app' ? YOU : owner ? OTHER : { owner: 'none', name: null },
          )
        )
          ptySize.noteSize(size);
      },
      currentSize: () => pty,
      now: () => now,
      after: () => () => {},
    });
    const geometry = () => ({ cols: OWN.cols, rows });
    const send = (size: TermGeometry, claim: boolean) => {
      if (!connected) return;
      view.noteReport(size);
      arbiter.report(id, app, { size, claim });
    };
    const ptySize = createPtySizeSync({
      term,
      faceLoaded: () => true,
      report: (size) => send(size, false),
    });
    const view = createGridView({
      term,
      fit: { fit: () => term.resize(OWN.cols, rows), proposeDimensions: geometry },
      proposeAsOwner: () => OWN,
      visible: () => true,
      onScreen: () => true,
      chosenFontSize: () => 14,
      initialOwner: YOU,
      report(size, claim) {
        if (claim) {
          ptySize.noteSize(size);
          send(size, claim);
        } else ptySize.afterFit();
      },
      send: () => {},
      onChange: () => {},
    });
    return {
      term,
      view,
      app,
      arbiter,
      id,
      pty: () => pty,
      applied,
      advance: () => {
        now += 500;
      },
      remote() {
        arbiter.report(id, link, { size: GRID, claim: true });
      },
      online(value: boolean) {
        connected = value;
        view.setConnected(value);
      },
    };
  }

  it.each(['typing', 'explicit claim'] as const)(
    '%s claims the full grid once even when the hint is shown',
    (mode) => {
      const h = wired();
      h.view.refit();
      h.advance();
      h.remote();
      h.advance();
      h.applied.length = 0;
      if (mode === 'typing') h.view.input('a');
      else h.view.claim();
      expect(h.pty()).toEqual(OWN);
      h.view.refit();
      expect(h.applied).toEqual([OWN]);
      expect([h.term.cols, h.term.rows]).toEqual([OWN.cols, OWN.rows]);
    },
  );

  it('a dropped claim during disconnect does not block the next counted input', () => {
    const h = wired();
    h.remote();
    h.advance();
    h.online(false);
    h.view.input('a');
    expect([h.term.cols, h.term.rows]).toEqual([GRID.cols, GRID.rows]);
    h.online(true);
    h.view.input('b');
    expect(h.arbiter.ownerOf(h.id)).toEqual(h.app);
  });

  it('the only window adopts again after leaving and returning', () => {
    const h = wired();
    h.view.refit();
    h.arbiter.left(h.id, h.app);
    h.arbiter.report(h.id, h.app, { size: GRID, claim: false });
    expect(h.arbiter.ownerOf(h.id)).toEqual(h.app);
    expect(h.pty()).toEqual(GRID);
  });
});

it('an earlier own echo never rewinds a more recent fit', () => {
  const { view, term } = rig(YOU);
  view.noteReport(OWN);
  view.noteReport(GRID);
  term.resize(GRID.cols, GRID.rows);
  view.apply(OWN, YOU);
  expect([term.cols, term.rows]).toEqual([GRID.cols, GRID.rows]);
});

it('flushes a deferred layout change even when replay ends with a held grid', () => {
  const { view } = rig(YOU);
  const resync = vi.fn();
  const replay = { active: true, resyncDue: true };
  applyTerminalGrid(replay, { type: 'term:size', sessionId: 's', size: GRID, owner: OTHER }, view);
  finishTerminalReplay(replay, view, resync);
  expect(resync).toHaveBeenCalledOnce();
});

it.each(['\x1b[A', '\x1b[B', '\x1b[D'])(
  'pointer-generated cursor input sends without claiming: %j',
  (data) => {
    const { view, events } = rig();
    view.input(data, 'pointer');
    expect(events).toEqual([['send', data]]);
    view.input(data);
    expect(events.slice(1)).toEqual([
      ['propose', 14],
      ['report', OWN, true],
      ['send', data],
    ]);
  },
);

it.each([YOU, OTHER])('a fit for %j waits until xterm is back on screen', (owner) => {
  const { view, term, fit, setOnScreen } = rig(owner);
  if (owner === OTHER) view.apply(GRID, OTHER);
  fit.proposeDimensions.mockClear();
  setOnScreen(false);
  expect(view.refit()).toBe(false);
  expect(fit.proposeDimensions).not.toHaveBeenCalled();
  expect(term).toMatchObject(GRID);
  setOnScreen(true);
  view.refit();
  expect(fit.proposeDimensions).toHaveBeenCalled();
});
