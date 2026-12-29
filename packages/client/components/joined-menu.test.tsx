// @vitest-environment jsdom
import { act, type RefObject, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { startMotion } from '../motion/engine';
import { type FakeWindow, fakeWindow } from '../motion/motion.fake';
import type { Box } from '../motion/piece';
import type { Shape } from '../motion/shapes';
import { triggerMenu } from '../workbench/menu-position';
import { ContextMenu } from './context-menu';
import { Popover } from './popover';

const gpu = vi.hoisted(() => ({ drawn: [] as { on?: string; shapes: readonly Shape[] }[] }));
vi.mock('../motion/shapes', () => ({
  MAX_SHAPES: 24,
  createRenderer: () => ({
    measure: () => {},
    rest: () => {},
    dispose: () => {},
    draw: (out: CanvasRenderingContext2D, shapes: readonly Shape[]) =>
      void gpu.drawn.push({ on: out.canvas.dataset.motion, shapes }),
  }),
}));

const FIELD: Box = [100, 100, 300, 138];
const FILL = 'rgb(30, 30, 40)';
const EDGE = 'rgb(90, 90, 100)';
/** jsdom does not take the short form apart. */
const ROUND = { borderTopLeftRadius: 7, borderBottomRightRadius: 7 };
let win: FakeWindow;
let root: Root;
let stop = () => {};
let host: HTMLElement;
const picked = vi.fn();

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  win = fakeWindow();
  gpu.drawn = [];
  picked.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  stop();
  stop = () => {};
  document.body.replaceChildren();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Field({ open, at = FIELD }: { open: 'below' | 'point' | null; at?: Box }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const items = [{ label: 'One', current: true, onClick: picked }];
  const place = (element: HTMLElement | null) => {
    if (element) win.put(element, at);
  };
  const rect = new DOMRect(at[0], at[1], at[2] - at[0], at[3] - at[1]);
  return (
    <>
      <button
        type="button"
        id="field"
        style={{ background: FILL, border: `1px solid ${EDGE}`, ...ROUND }}
        ref={(element) => {
          (trigger as RefObject<HTMLButtonElement | null>).current = element;
          place(element);
        }}
      />
      {open && (
        <ContextMenu
          menu={open === 'below' ? { ...triggerMenu(rect), items } : { x: 40, y: 50, items }}
          onClose={() => {}}
          triggerRef={trigger}
        />
      )}
    </>
  );
}
const field = () => document.getElementById('field') as HTMLElement;
const menu = () => document.querySelector<HTMLElement>('.popover') as HTMLElement;
const show = async (open: 'below' | 'point' | null, at?: Box) => {
  await act(async () => root.render(<Field open={open} at={at} />));
};

describe('a list and its field', () => {
  it('are one shape at rest, in the colours of the field', async () => {
    document.documentElement.style.setProperty('--border', EDGE);
    await show('below');
    expect(menu().dataset.joined).toBe('below');
    expect([menu().style.left, menu().style.top]).toEqual(['100px', '138px']);
    expect(menu().style.width).toBe('200px');
    expect(menu().style.getPropertyValue('--popover-background')).toBe(FILL);
    expect(menu().style.getPropertyValue('--popover-border')).toBe(EDGE);
    expect(field().style.background).toBe(FILL);
    expect(field().style.borderRadius).toBe('7px 7px 0 0');
    await show(null);
    expect(field().style.background).toBe(FILL);
    expect(field().style.borderBottomRightRadius).toBe('7px');
    expect(field().style.outline).toBe('');
  });

  it('a button that looks pressed while its list is open gives it the colour of what it is on', async () => {
    const look = document.head.appendChild(document.createElement('style'));
    look.textContent = `
      #button { border: 1px solid transparent; }
      #button[aria-expanded='true'] { background: rgb(80, 20, 40); border-color: rgb(255, 0, 90); }`;
    const At = ({ open }: { open: boolean }) => (
      <div style={{ background: FILL }}>
        <button
          type="button"
          id="button"
          aria-expanded={open}
          ref={(element) => {
            if (element) win.put(element, FIELD);
          }}
        />
        {open && (
          <ContextMenu
            menu={{ ...triggerMenu(new DOMRect(100, 100, 200, 38)), items: [] }}
            onClose={() => {}}
          />
        )}
      </div>
    );
    await act(async () => root.render(<At open={false} />));
    document.getElementById('button')?.click();
    await act(async () => root.render(<At open />));
    expect(menu().dataset.joined).toBe('below');
    expect(menu().style.getPropertyValue('--popover-background')).toBe(FILL);
    look.remove();
  });

  it('open upward where there is no room below', async () => {
    const low = window.innerHeight - 44;
    await show('below', [100, low, 300, low + 38]);
    expect(menu().dataset.joined).toBe('above');
    expect(field().style.borderRadius).toBe('0 0 7px 7px');
  });

  it('a menu at a point is joined to nothing and keeps the raised colour', async () => {
    await show('point');
    expect(menu().dataset.joined).toBeUndefined();
    expect(menu().style.getPropertyValue('--popover-background')).toBe('');
    expect(field().style.outline).toBe('');
  });

  it('stand in the same shape without any motion', async () => {
    setMotionSettings({ animationsEnabled: true, reduceMotion: true });
    stop = startMotion(host.appendChild(document.createElement('div')));
    await show('below');
    win.put(menu(), [100, 138, 300, 260]);
    await act(async () => win.layout());
    expect(gpu.drawn).toHaveLength(0);
    expect(menu().dataset.moving).toBeUndefined();
    expect(menu().dataset.joined).toBe('below');
  });

  it('are painted alike while they move, and a row can be pressed from the first frame', async () => {
    stop = startMotion(document.body.appendChild(document.createElement('div')));
    await show(null);
    // The first look has nothing to move from.
    win.hide(false);
    await show('below');
    win.put(menu(), [100, 138, 300, 260]);
    await act(async () => win.layout());
    win.frame();
    const { on, shapes } = gpu.drawn[gpu.drawn.length - 1];
    expect(on).toBe('pour');
    expect(shapes).toHaveLength(2);
    expect(new Set(shapes.map(({ tone }) => JSON.stringify(tone))).size).toBe(1);
    expect(shapes[1].tone).toMatchObject({ fill: FILL });
    expect(field().style.background).toContain(FILL);

    expect(menu().dataset.moving).toBe('');
    expect(menu().inert).toBeFalsy();
    await act(async () => menu().querySelector('button')?.click());
    expect(picked).toHaveBeenCalledTimes(1);

    await show(null);
    win.layout();
    win.run(2000);
    expect(document.querySelectorAll('canvas[data-motion], [data-moving]')).toHaveLength(0);
    expect(field().style.background).toBe(FILL);
    expect(win.waiting).toBe(0);
  });

  it('stay in line when the field changes its size or place', async () => {
    await show('below');
    win.put(field(), [80, 100, 300, 170]);
    await act(async () => win.layout());
    const { left, top, width } = menu().style;
    expect([left, top, width]).toEqual(['80px', '170px', '220px']);
  });

  it('keep to the pixels of a scaled screen', async () => {
    vi.stubGlobal('devicePixelRatio', 1.25);
    await show('below', [100, 100, 300, 138.4]);
    expect(menu().style.top).toBe('138.4px');
  });

  it('go together when the page scrolls on under them', async () => {
    stop = startMotion(document.body.appendChild(document.createElement('div')));
    await show(null);
    win.hide(false);
    await show('below');
    win.put(menu(), [100, 138, 300, 260]);
    await act(async () => win.layout());
    win.run(2000);
    await show(null);
    win.layout();
    win.run(50);
    win.put(field(), [100, 60, 300, 98]);
    win.frame();
    const neck = gpu.drawn[gpu.drawn.length - 1].shapes[0];
    expect(Math.abs(neck.box[1] - 60)).toBeLessThan(3);

    const pane = document.body.appendChild(document.createElement('div'));
    pane.style.overflow = 'auto';
    win.put(pane, [0, 80, 400, 400]);
    pane.append(host);
    win.frame();
    // Half hidden, it has its own look again and what is left of the picture fades.
    expect(field().style.background).toBe(FILL);
    win.run(200);
    expect(document.querySelectorAll('canvas[data-motion]')).toHaveLength(0);
  });
});

describe('a scroll', () => {
  it('closes a menu only where it moves its control', async () => {
    const closed = vi.fn();
    const trigger = document.body.appendChild(document.createElement('button'));
    const pane = document.body.appendChild(document.createElement('div'));
    win.put(trigger, FIELD);
    const popover = (
      <Popover
        anchor={trigger.getBoundingClientRect()}
        triggerRef={{ current: trigger }}
        onClose={closed}
      >
        text
      </Popover>
    );
    await act(async () => root.render(popover));
    win.frame();
    pane.dispatchEvent(new Event('scroll'));
    expect(closed).not.toHaveBeenCalled();
    pane.append(trigger);
    pane.dispatchEvent(new Event('scroll'));
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
