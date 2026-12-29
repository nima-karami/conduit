// @vitest-environment jsdom
import { act, type ReactNode, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMotionSettings } from './allowed';
import { startMotion } from './engine';
import { type FakeWindow, fakeWindow } from './motion.fake';
import type { Box } from './piece';
import { drain } from './removals';
import type { Shape } from './shapes';
import { type SurfaceSpec, useSurface } from './surfaces';
import { markOf, openFrom, useTraveller } from './travellers';

const gpu = vi.hoisted(() => ({
  there: true,
  drawn: [] as { on: string | undefined; shapes: readonly Shape[] }[],
  made: 0,
  disposed: 0,
  rested: 0,
  lose: () => {},
}));
vi.mock('./shapes', () => ({
  MAX_SHAPES: 24,
  createRenderer: (onLost: () => void) => {
    if (!gpu.there) throw new Error('no WebGL2');
    gpu.made++;
    gpu.lose = onLost;
    return {
      measure: () => {},
      rest: () => void gpu.rested++,
      dispose: () => void gpu.disposed++,
      draw: (out: CanvasRenderingContext2D, shapes: readonly Shape[]) => {
        out.canvas.width = 1440;
        gpu.drawn.push({ on: out.canvas.dataset.motion, shapes });
      },
    };
  },
}));

const LEFT: Box = [12, 80, 244, 888];
const MAIN: Box = [255, 80, 1428, 888];
const EDITOR: Box = [287, 80, 1077, 888];
const RIGHT: Box = [1088, 80, 1428, 888];
const BAR: Box = [12, 12, 1428, 69];
const MENU: Box = [1196, 69, 1416, 204];

let win: FakeWindow;
let root: Root;
let stop: () => void;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  win = fakeWindow();
  Object.assign(gpu, { there: true, drawn: [], made: 0, disposed: 0, rested: 0 });
  const host = document.createElement('div');
  const app = document.createElement('div');
  app.id = 'app';
  document.body.append(host, app);
  root = createRoot(app);
  stop = startMotion(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  stop();
  document.body.replaceChildren();
  delete document.documentElement.dataset.dividing;
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Panel({ at, children, ...spec }: SurfaceSpec & { at: Box; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useSurface(ref, spec);
  return (
    <div
      data-testid={spec.id}
      ref={(element) => {
        ref.current = element;
        if (element) win.put(element, at);
      }}
    >
      {children}
    </div>
  );
}
function Row({ of, at, mark }: { of: string; at: Box; mark?: Box }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useTraveller(ref, of);
  return (
    <div
      className="row"
      ref={(element) => {
        ref.current = element;
        if (element) win.put(element, at);
      }}
    >
      {mark && (
        <i className="live-mark" ref={(element) => void (element && win.put(element, mark))} />
      )}
      {of}
    </div>
  );
}

const show = async (page: ReactNode) => {
  await act(async () => root.render(page));
  win.layout();
};
const dashboard = (children?: ReactNode) => (
  <>
    <Panel id="left" layer="page" home="main" at={LEFT} />
    <Panel key="dashboard" id="main" layer="page" at={MAIN}>
      {children}
    </Panel>
  </>
);
const editor = (children?: ReactNode) => (
  <>
    <Panel id="left" layer="page" home="main" at={[12, 80, 276, 888]}>
      {children}
    </Panel>
    <Panel key="editor" id="main" layer="page" at={EDITOR} />
    <Panel id="right" layer="page" home="main" at={RIGHT} />
  </>
);
const bar = (menu: boolean) => (
  <>
    <Panel id="app" layer="bar" at={BAR} />
    {menu && (
      <Panel
        id="account"
        layer="bar"
        joined="app"
        from={() => new DOMRect(1389, 28, 26, 26)}
        at={MENU}
      />
    )}
  </>
);

const canvases = () => document.querySelectorAll('canvas').length;
const last = () => gpu.drawn[gpu.drawn.length - 1].shapes;
const boxes = (shapes: readonly Shape[]) => shapes.map(({ box }) => box);
function expectRest() {
  expect(canvases()).toBe(0);
  expect(win.waiting).toBe(0);
  expect(document.querySelectorAll('[data-moving], [data-farewell]')).toHaveLength(0);
}

describe('at rest', () => {
  it('nothing is drawn and no frame is asked for, not even for the first page', async () => {
    await show(dashboard());
    expect(gpu.drawn).toHaveLength(0);
    expectRest();
  });

  it('is what a move ends in, with nothing left on the elements', async () => {
    await show(dashboard());
    await show(editor());
    expect(canvases()).toBe(1);
    win.run(3000);
    expectRest();
    expect(gpu.rested).toBeGreaterThan(0);
    for (const panel of document.querySelectorAll<HTMLElement>('[data-surface]'))
      expect(panel.style.opacity).toBe('');
  });

  it('gives everything back when it stops half-way', async () => {
    await show(dashboard());
    await show(editor());
    win.run(100);
    stop();
    expectRest();
    expect(gpu.disposed).toBe(1);
    expect(document.querySelectorAll('[data-surface]')).toHaveLength(0);
  });
});

describe('a page change', () => {
  it('starts from where the panels were: a new one is a part of the one it comes out of', async () => {
    await show(dashboard());
    await show(editor());
    const [left, main, right] = boxes(gpu.drawn[0].shapes);
    expect(left).toEqual(LEFT);
    expect([main[0], main[1], right[2], right[3]]).toEqual(MAIN);
    expect(right[0]).toBeLessThan(main[2]);
  });

  it('melts only what becomes one, and keeps all others apart', async () => {
    await show(editor());
    await show(dashboard());
    win.run(100);
    const [left, main, guest] = last();
    expect(left.kin).toEqual([]);
    expect(main.kin).toEqual([2]);
    expect(guest.kin).toEqual([1]);
    expect(left.gap).toBeGreaterThan(10);
  });

  it('shows what stands on no panel only when nothing on its way is over it any more', async () => {
    const between: Box = [287, 80, 1077, 888];
    await show(<Panel key="d" id="main" layer="page" at={MAIN} />);
    await show(
      <>
        <Panel key="r" id="right" layer="page" home="main" at={RIGHT} />
        <Panel key="n" id="note" layer="page" home="main" bare at={between} />
      </>,
    );
    const note = document.querySelector<HTMLElement>('[data-testid=note]');
    let seenAt: Box | undefined;
    while (win.waiting && !seenAt) {
      expect(last()).toHaveLength(1);
      if (note?.style.opacity !== '0') seenAt = last()[0].box;
      win.frame();
    }
    expect(seenAt?.[0]).toBeGreaterThan(1070);
    win.run(3000);
    expect(note?.style.opacity).toBe('');
    expectRest();
  });

  it('leaves the panels where they are when only what is on them changes', async () => {
    const page = (shows: string) => (
      <>
        <Panel id="left" layer="page" home="main" at={LEFT} />
        <Panel id="main" layer="page" shows={shows} at={MAIN} />
      </>
    );
    await show(page('agents'));
    await show(page('machines'));
    while (win.waiting) {
      expect(boxes(last())).toEqual([LEFT, MAIN]);
      win.frame();
    }
    expectRest();
  });

  it('goes on from the shapes on the screen when another one interrupts it', async () => {
    await show(dashboard());
    await show(editor());
    win.run(120);
    const before = boxes(last());
    gpu.drawn.length = 0;
    await show(dashboard());
    const after = boxes(gpu.drawn[0].shapes);
    expect(after).toHaveLength(before.length);
    after.forEach((box, i) => {
      box.forEach((edge, k) => {
        expect(edge).toBeCloseTo(before[i][k], 5);
      });
    });
    win.run(3000);
    expectRest();
  });

  it('takes along what stays on a panel that goes elsewhere, its tabs too', async () => {
    const group = (left: number, right = false) => (
      <>
        {right && <Panel id="right" layer="page" at={RIGHT} />}
        <Panel id="group-2" layer="page" rides at={[left, 117, 1077, 888]} />
        <Panel
          id="tabs-2"
          layer="page"
          joined="group-2"
          panel={() => document.querySelector('.tab')}
          at={[left, 80, 1077, 117]}
        >
          <i
            className="tab"
            ref={(tab) => void (tab && win.put(tab, [left, 80, left + 90, 117]))}
          />
        </Panel>
      </>
    );
    await show(group(600));
    await show(group(700, true));
    for (let i = 0; i < 12; i++) {
      win.frame();
      const tab = last().at(-1);
      for (const id of ['group-2', 'tabs-2']) {
        const at = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.style.translate;
        expect(700 + Number.parseFloat(at || '0')).toBeCloseTo(tab?.box[0] ?? 0, 0);
      }
    }
    win.run(3000);
    expectRest();
    for (const id of ['group-2', 'tabs-2'])
      expect(document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.style.translate).toBe(
        '',
      );
  });

  it('leaves the page as it is laid out: only paint is covered', async () => {
    await show(dashboard());
    await show(editor());
    win.run(60);
    for (const panel of document.querySelectorAll<HTMLElement>('#app [data-surface]'))
      for (const name of ['width', 'height', 'transform', 'display', 'pointer-events', 'clip-path'])
        expect(panel.style.getPropertyValue(name)).toBe('');
  });

  it('takes the rows along that both pages have', async () => {
    await show(dashboard(<Row key="d" of="one" at={[276, 200, 1400, 252]} />));
    await show(editor(<Row key="e" of="one" at={[20, 320, 268, 352]} />));
    const row = document.querySelector<HTMLElement>('#app [data-testid=left] .row');
    const copy = [...document.querySelectorAll<HTMLElement>('[data-farewell] .row')].find(
      ({ style }) => style.transform !== '',
    );
    expect(row?.style.opacity).toBe('0');
    expect(copy?.style.transform).toBe('translate(256.0px,-120.0px) scale(1.000)');
    expect(copy?.closest('[aria-hidden=true]')).not.toBeNull();
    win.run(3000);
    expect(row?.style.opacity).toBe('');
    expectRest();
  });

  describe('of rows with a mark', () => {
    const NOWHERE: Box = [0, 0, 0, 0];
    const flying = () =>
      [...document.querySelectorAll<HTMLElement>('body > [data-farewell] *')].filter(
        ({ style }) => style.transform !== '',
      );
    /** Dashboard stays mounted under the Editor, without a box. */
    const both = (editorShown: boolean) => (
      <>
        <Panel key="d" id="main" layer="page" at={editorShown ? NOWHERE : MAIN}>
          <Row
            of="one"
            at={editorShown ? NOWHERE : [276, 200, 1400, 252]}
            mark={editorShown ? NOWHERE : [290, 214, 314, 238]}
          />
        </Panel>
        {editorShown && (
          <>
            <Panel key="l" id="left" layer="page" home="main" at={LEFT}>
              <Row of="one" at={[20, 320, 268, 352]} mark={[30, 327, 48, 345]} />
            </Panel>
            <Panel key="e" id="main" layer="page" at={EDITOR}>
              <Row of={markOf('one')} at={[301, 89, 319, 107]} mark={[301, 89, 319, 107]} />
            </Panel>
          </>
        )}
      </>
    );

    it('matches the marks, and measures a page that is only hidden on its copy', async () => {
      await show(both(false));
      await show(both(true));
      expect(flying().map(({ style }) => style.transform)).toEqual([
        'translate(263.0px,-110.0px) scale(1.000)',
      ]);
      win.run(3000);
      expectRest();
    });

    it('sends the mark of the one being opened to its tab, once', async () => {
      await show(both(false));
      openFrom('one');
      await show(both(true));
      expect(flying().map(({ style }) => style.transform)).toContain(
        'translate(-8.0px,128.0px) scale(1.250)',
      );
      win.run(3000);
      expectRest();
      await show(both(false));
      win.run(3000);
      await show(both(true));
      expect(flying()).toHaveLength(1);
    });
  });
});

describe('a view on a panel that stays', () => {
  const page = (view: string | null) => (
    <>
      <Panel id="main" layer="page" at={MAIN} />
      {view && (
        <Panel id="view" layer="view" home="main" shows={view} at={RIGHT}>
          {view}
        </Panel>
      )}
    </>
  );
  it('fades with nothing drawn, in place of another and when it goes', async () => {
    await show(page('files'));
    await show(page('changes'));
    const view = document.querySelector<HTMLElement>('[data-testid=view]');
    expect(view?.style.opacity).toBe('0');
    win.run(3000);
    expect(view?.style.opacity).toBe('');
    await show(page(null));
    expect(document.querySelector('[data-farewell]')?.textContent).toBe('changes');
    win.run(3000);
    expect(gpu.drawn).toHaveLength(0);
    expectRest();
  });
  it('leaves with its panel, not a second time by itself', async () => {
    await show(page('files'));
    await show(null);
    const left = [...document.querySelectorAll('[data-farewell]')];
    expect(left.map(({ textContent }) => textContent)).toEqual(['']);
  });
});

describe('no motion at all', () => {
  const change = async () => {
    await show(dashboard());
    await show(editor());
    expect(gpu.drawn).toHaveLength(0);
    expectRest();
  };
  it('when the person has turned it off', async () => {
    setMotionSettings({ animationsEnabled: true, reduceMotion: true });
    await change();
  });
  it('when the system asks for less of it', async () => {
    win.reduceMotion(true);
    await change();
  });
  it('while the window is hidden', async () => {
    win.hide(true);
    await change();
  });
  it('without WebGL', async () => {
    stop();
    gpu.there = false;
    stop = startMotion(document.body.appendChild(document.createElement('div')));
    await change();
  });
  it('while a divider is dragged', async () => {
    document.documentElement.dataset.dividing = 'x';
    await change();
  });
  it('when the window changes its size', async () => {
    await show(dashboard());
    vi.stubGlobal('innerWidth', 1000);
    await show(editor());
    expect(gpu.drawn).toHaveLength(0);
    expectRest();
  });
});

it('stops at once when the window is hidden, and what changed meanwhile does not move', async () => {
  await show(dashboard());
  await show(editor());
  win.run(60);
  win.hide(true);
  expectRest();
  await show(dashboard());
  gpu.drawn.length = 0;
  win.hide(false);
  expect(gpu.drawn).toHaveLength(0);
  expectRest();
});

it('shows the page at once when the context is lost, and tries once more', async () => {
  await show(dashboard());
  await show(editor());
  win.run(60);
  gpu.lose();
  expectRest();
  gpu.drawn.length = 0;
  await show(dashboard());
  expect(gpu.drawn).toHaveLength(0);
  win.hide(true);
  win.hide(false);
  await show(editor());
  expect(gpu.drawn.length).toBeGreaterThan(0);
  gpu.lose();
  win.hide(true);
  win.hide(false);
  expect(gpu.made).toBe(2);
});

describe('what hangs from the bar', () => {
  it('grows out of its control and stays inside the bar with its near end', async () => {
    await show(bar(false));
    await show(bar(true));
    const [app, menu] = gpu.drawn[0].shapes;
    expect(app.box).toEqual(BAR);
    expect(menu.box).toEqual([1389, 28, 1415, 54]);
    win.run(400);
    expect(last()[1].box[1]).toBeLessThan(BAR[3]);
    win.run(2000);
    expectRest();
  });

  it('is over as soon as the bar has it back', async () => {
    await show(bar(true));
    await show(bar(false));
    let frames = 0;
    while (win.waiting && frames < 200) {
      win.frame();
      frames++;
    }
    expect(frames).toBeLessThan(30);
    expectRest();
  });
});

it('leaves a dialog alone while another opens over it', async () => {
  const dialogs = (second: boolean) => (
    <>
      <Panel id="one" layer="dialog" at={[400, 200, 1000, 700]} />
      {second && <Panel id="two" layer="dialog" at={[500, 300, 900, 500]} />}
    </>
  );
  await show(dialogs(false));
  await show(dialogs(true));
  expect(last()).toHaveLength(1);
  const moving = [...document.querySelectorAll<HTMLElement>('[data-moving]')];
  expect(moving.map(({ dataset }) => dataset.surface)).toEqual(['two']);
});

describe('what hangs from the bottom bar', () => {
  const BOTTOM: Box = [287, 856, 1077, 888];
  const BRANCH: Box = [300, 596, 560, 856];
  const page = (menu: boolean) => (
    <>
      <Panel id="bottom" layer="page" home="main" at={BOTTOM} />
      <Panel id="app" layer="bar" at={BAR} />
      {menu && (
        <Panel
          id="branch"
          layer="bar"
          joined="bottom"
          from={() => new DOMRect(300, 860, 90, 24)}
          at={BRANCH}
        />
      )}
    </>
  );

  it('is drawn with that bar while it grows, and gives the bar back after', async () => {
    await show(page(false));
    await show(page(true));
    const bar = document.querySelector<HTMLElement>('[data-testid=bottom]');
    expect(boxes(gpu.drawn[0].shapes)).toContainEqual(BOTTOM);
    expect(bar?.dataset.lent).toBe('');
    expect(boxes(gpu.drawn[0].shapes)).not.toContainEqual(BAR);
    win.run(3000);
    expect(bar?.dataset.lent).toBeUndefined();
    expectRest();
  });
});

describe('a dialog that leaves what was pressed', () => {
  const BUTTON: Box = [100, 100, 230, 130];
  const DIALOG: Box = [400, 300, 900, 600];
  const button = () => document.querySelector<HTMLElement>('[data-testid=opener]');
  const pops = {
    paint: { fill: 'rgb(8, 8, 12)', edge: 'rgb(60, 60, 64)' },
    from: () => new DOMRect(100, 100, 130, 30),
    leaves: button,
    returns: () => {
      const control = button();
      return control && { control, joined: true };
    },
  };
  const page = (open: boolean, at = DIALOG) => (
    <>
      <Panel id="main" layer="page" at={MAIN} />
      <button
        type="button"
        data-testid="opener"
        ref={(element) => void (element && win.put(element, BUTTON))}
      />
      {open && <Panel id="ask" layer="dialog" pops={pops} at={at} />}
    </>
  );

  it('is one surface with the control in its colours, opens, and leaves nothing behind', async () => {
    await show(page(false));
    await show(page(true));
    const [neck, drop] = gpu.drawn[0].shapes;
    expect(neck.box).toEqual(BUTTON);
    expect(button()?.style.opacity).toBe('1');
    expect(drop.kin).toEqual([0]);
    expect(drop.tone).toEqual(pops.paint);
    win.run(3000);
    expect(last().map(({ box }) => box.map(Math.round))).toEqual([DIALOG]);
    expectRest();
    expect(button()?.style.opacity).toBe('');
  });

  it('is gone from the page at once, and its drop goes back into the control', async () => {
    await show(page(true));
    const dialog = document.querySelector('[data-testid=ask]');
    await show(page(false));
    expect(dialog?.isConnected).toBe(false);
    win.run(400);
    expect(boxes(last())[0][2]).toBeLessThan(DIALOG[0]);
    win.run(3000);
    expectRest();
    expect(button()?.style.opacity).toBe('');
  });

  it('takes along what is on it when it grows', async () => {
    await show(page(true));
    win.run(3000);
    await show(
      <>
        {page(true, [400, 280, 900, 620])}
        <Panel id="toast:t1" layer="toast" at={[1000, 820, 1300, 868]} />
      </>,
    );
    const dialog = document.querySelector<HTMLElement>('[data-testid=ask]');
    const down = () => Number.parseFloat(dialog?.style.translate.split(' ')[1] ?? '0');
    // Where it stood.
    expect(down()).toBeCloseTo(20, 0);
    win.run(120);
    expect(down()).toBeLessThan(19);
    win.run(3000);
    expectRest();
    expect(dialog?.style.translate).toBe('');
  });
});

describe('a row that is removed', () => {
  const ROW: Box = [20, 200, 260, 230];
  const NOTICE: Box = [1000, 820, 1300, 868];
  const removal = { id: 'removal:1', paint: { fill: 'rgb(8, 8, 12)', edge: 'rgb(60, 60, 64)' } };
  const page = (notice: boolean) => (
    <>
      <Panel id="main" layer="page" at={MAIN} />
      {notice && <Panel id="toast:t1" layer="toast" removal={removal} at={NOTICE} />}
    </>
  );
  const remove = () =>
    drain({ removal, element: document.createElement('div'), box: ROW, radius: 6, x: 240 });

  it('becomes the notice that speaks of it, in the colours of its list', async () => {
    await show(page(false));
    expect(remove()).toBe(true);
    win.run(50);
    expect(last()).toHaveLength(1);
    expect(last()[0].tone).toEqual(removal.paint);
    await show(page(true));
    expect(last()).toHaveLength(1);
    win.run(4000);
    expect(last().map(({ box }) => box.map(Math.round))).toEqual([NOTICE]);
    expectRest();
  });

  it('falls and is gone where there is no notice', async () => {
    await show(page(false));
    remove();
    win.run(3000);
    expectRest();
  });

  it('only goes where nothing can move', async () => {
    await show(page(false));
    stop();
    expect(remove()).toBe(false);
  });
});

it('fades the dimming in with its dialog and out after it', async () => {
  // A page stands first: nothing moves on the first one there is.
  const dialog = (open: boolean) => (
    <>
      <Panel id="main" layer="page" at={MAIN} />
      {open && (
        <div data-testid="backdrop" style={{ zIndex: 60 }}>
          <Panel id="ask" layer="dialog" at={[400, 200, 1000, 700]} />
        </div>
      )}
    </>
  );
  await show(dialog(false));
  await show(dialog(true));
  const backdrop = document.querySelector<HTMLElement>('[data-testid=backdrop]');
  expect(backdrop?.style.getPropertyValue('background-color')).toContain('--scrim');
  win.run(3000);
  expect(backdrop?.style.getPropertyValue('background-color')).toBe('');
  await show(dialog(false));
  expect(document.querySelector('[data-motion-veil]')).not.toBeNull();
  win.run(3000);
  expect(document.querySelector('[data-motion-veil]')).toBeNull();
  expectRest();
});
