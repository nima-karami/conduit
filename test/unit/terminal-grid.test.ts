import { expect, it, vi } from 'vitest';
import { applyTerminalGrid, finishTerminalReplay } from '../../webview/components/terminal-pane';
import { createGridView, legacyOwner, mirrorLayout } from '../../webview/terminal-grid';

const OWN = { cols: 120, rows: 40 };
const GRID = { cols: 200, rows: 60 };
const YOU = { owner: 'you', name: null } as const;
const OTHER = { owner: 'other', name: 'Mac' } as const;

function rig(initialOwner = OTHER as typeof OTHER | typeof YOU) {
  let visible = true;
  const events: unknown[] = [];
  const term = {
    ...GRID,
    options: { fontSize: 14 },
    resize(cols: number, rows: number) {
      term.cols = cols;
      term.rows = rows;
    },
  };
  const fit = {
    proposeDimensions: vi.fn(() => OWN),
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
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
    },
  };
}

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
      ['fit', 14],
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
  expect(events).toEqual([]);
});

it('an owner refit reports without a claim', () => {
  const { view, events } = rig(YOU);
  view.refit();
  expect(events).toEqual([
    ['fit', 14],
    ['report', OWN, false],
  ]);
});

it('claim restores the chosen font size before fitting', () => {
  const { view, term, events } = rig();
  view.apply(GRID, OTHER);
  expect(term.options.fontSize).toBeLessThan(14);
  view.claim();
  expect(events).toEqual([
    ['fit', 14],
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
