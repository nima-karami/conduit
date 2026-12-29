// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { type FakeWindow, fakeWindow } from '../motion/motion.fake';
import { IconWorking, Loading, LogoWaiting, Waiting } from './loading';
import { untilSaid } from './said.testing';

let win: FakeWindow;
let root: Root;
let host: HTMLElement;
/** Canvases in the page that were painted, once per painting. */
let paintings: HTMLCanvasElement[] = [];
/** Skeletons that were turned into water: each is read back from its canvas once. */
let rasterised = 0;
let resizers: Array<(width: number, height: number) => void> = [];

/** What the drawing asks of a canvas; jsdom draws nothing. */
function context(canvas: HTMLCanvasElement) {
  const painted = () => {
    if (canvas.isConnected) paintings.push(canvas);
  };
  const data = (width: number, height: number) => ({
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  });
  return {
    canvas,
    scale: () => {},
    beginPath: () => {},
    roundRect: () => {},
    fill: () => {},
    fillRect: () => {},
    clearRect: () => {},
    drawImage: painted,
    putImageData: painted,
    createImageData: data,
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      rasterised++;
      return data(width, height);
    },
  };
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  win = fakeWindow();
  paintings = [];
  rasterised = 0;
  resizers = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly seen = new Set<Element>();
      constructor(callback: ResizeObserverCallback) {
        resizers.push((width, height) => {
          const entries = [...this.seen].map((target) => ({
            target,
            contentRect: { width, height },
          }));
          callback(entries as unknown as ResizeObserverEntry[], this as never);
        });
      }
      observe(element: Element) {
        this.seen.add(element);
      }
      unobserve(element: Element) {
        this.seen.delete(element);
      }
      disconnect() {
        this.seen.clear();
      }
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return context(this) as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA');
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = (node: ReactNode) =>
  act(async () => {
    root.render(node);
  });
const pressed = vi.fn();
const rows = (
  <button type="button" onClick={pressed}>
    Rows
  </button>
);
const show = (ready: boolean, children: ReactNode = rows) =>
  render(
    <Loading ready={ready} kind="rows" label="Loading sessions">
      {children}
    </Loading>,
  );
/** The drawing code arrives, and then the box is measured. */
async function measured(width = 480, height = 320): Promise<void> {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await act(async () => {
    for (const resize of resizers) resize(width, height);
  });
}
const run = (ms: number) =>
  act(async () => {
    win.run(ms);
  });
/** Waiting long enough to have been seen. */
async function seen(): Promise<void> {
  await show(false);
  await measured();
  await run(600);
}

const find = (selector: string) => host.querySelector<HTMLElement>(selector);
const canvas = () => find('canvas');
const content = () => find('.still-water__content') as HTMLElement;
const filters = () => document.querySelectorAll('filter').length;
const busy = () => find('.still-water')?.getAttribute('aria-busy');
/** The content as it is when nothing was ever over it. */
function expectAtRest(): void {
  expect(content().textContent).toBe('Rows');
  expect(content().getAttribute('style')).toBeNull();
  expect(canvas()).toBeNull();
  expect(filters()).toBe(0);
  expect(find('[role="status"]')).toBeNull();
  expect(win.waiting).toBe(0);
}

it('draws nothing for the first moment, and what arrives then leaves no trace', async () => {
  await show(false);
  expect(busy()).toBe('true');
  await measured();
  await run(130);
  expect(paintings).toHaveLength(0);
  await show(true);
  expect(busy()).toBeNull();
  expectAtRest();
  expect(paintings).toHaveLength(0);
});

it('makes no water for a load that is over before anything shows', async () => {
  await show(false);
  await measured();
  await run(100);
  await show(true);
  expect(rasterised).toBe(0);
});

it('holds room for itself in a box that is as high as its content, until it rests', async () => {
  const under = () => find('.still-water__under');
  await render(
    <Loading ready={false} kind="rows" label="Loading" room={180}>
      {rows}
    </Loading>,
  );
  expect(under()?.style.minHeight).toBe('180px');
  await measured(480, 180);
  await run(600);
  await render(
    <Loading ready kind="rows" label="Loading" room={180}>
      {rows}
    </Loading>,
  );
  await run(1300);
  expect(under()).toBeNull();
  expectAtRest();
  await render(<Waiting kind="rows" label="Loading" room={90} />);
  expect(under()?.style.minHeight).toBe('90px');
});

it('still lands when the content that arrives changes the height of the box', async () => {
  let height = 180;
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(480);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => height);
  await show(false);
  await measured(480, height);
  await run(600);
  height = 400;
  await show(true);
  // The observer reports after the arrival has begun.
  await measured(480, height);
  expect(filters()).toBe(2);
  await run(100);
  expect(content().style.opacity).toBe('0');
});

it('then draws the skeleton, hidden from readers, and draws it anew for another box', async () => {
  await seen();
  expect(canvas()?.style.opacity).toBe('1');
  expect(canvas()?.parentElement?.getAttribute('aria-hidden')).toBe('true');
  const before = canvas()?.style.width;
  await measured(900, 320);
  await run(100);
  expect(canvas()?.style.width).not.toBe(before);
});

it('keeps drawing while it waits, but less often than the screen', async () => {
  await seen();
  paintings = [];
  await run(1000);
  expect(paintings.length).toBeGreaterThan(20);
  expect(paintings.length).toBeLessThan(35);
});

it('lands content that was waited for, usable at once, and leaves nothing on it', async () => {
  await seen();
  await show(true);
  expect(content().textContent).toBe('Rows');
  expect(busy()).toBeNull();
  expect(content().style.opacity).toBe('0');
  expect(filters()).toBe(2);
  await run(700);
  expect(Number(content().style.opacity)).toBeGreaterThan(0);
  expect(content().style.filter).toContain('#still-water-');
  expect(canvas()).not.toBeNull();
  await run(600);
  expectAtRest();
});

it.each(['pointerdown', 'keydown', 'wheel', 'touchstart'])(
  'ends the arrival at a %s in the content, which still gets it',
  async (type) => {
    await seen();
    await show(true);
    const button = find('button') as HTMLElement;
    const got = vi.fn();
    button.addEventListener(type, got);
    const event = new Event(type, { bubbles: true, cancelable: true });
    await act(async () => {
      button.dispatchEvent(event);
    });
    expectAtRest();
    expect(got).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);
    expect(find('button')).toBe(button);
    await act(async () => button.click());
    expect(pressed).toHaveBeenCalled();
  },
);

it('waits again when the content leaves, also in the middle of an arrival', async () => {
  await seen();
  await show(true);
  await run(100);
  await show(false);
  expect(busy()).toBe('true');
  expect(filters()).toBe(0);
  expect(canvas()?.style.opacity).toBe('0');
  await run(600);
  expect(canvas()?.style.opacity).toBe('1');
  await show(true);
  await run(1300);
  expectAtRest();
  await show(false);
  await measured();
  await run(600);
  expect(canvas()?.style.opacity).toBe('1');
});

it('shows one still skeleton where motion is reduced, and only fades to the content', async () => {
  setMotionSettings({ animationsEnabled: true, reduceMotion: true });
  await show(false);
  await measured();
  await run(250);
  const opacity = Number(canvas()?.style.opacity);
  expect(opacity).toBeGreaterThan(0);
  expect(opacity).toBeLessThan(1);
  await run(600);
  expect(paintings).toHaveLength(1);
  expect(win.waiting).toBe(0);
  await show(true);
  await run(130);
  expect(filters()).toBe(0);
  expect(content().style.filter).toBe('');
  expect(Number(content().style.opacity)).toBeGreaterThan(0);
  expect(Number(content().style.opacity)).toBeLessThan(1);
  await run(130);
  expectAtRest();
});

it('shows and hides without a fade where motion is off', async () => {
  setMotionSettings({ animationsEnabled: false, reduceMotion: false });
  await show(false);
  await measured();
  await run(100);
  expect(paintings).toHaveLength(0);
  await run(100);
  expect(canvas()?.style.opacity).toBe('1');
  await show(true);
  expectAtRest();
});

it('does not bend content that holds a frame', async () => {
  await seen();
  await show(
    true,
    <>
      <iframe title="preview" />
      Rows
    </>,
  );
  expect(filters()).toBe(0);
  await run(130);
  expect(content().style.filter).toBe('');
  await run(130);
  expectAtRest();
});

it('waits alone where the content comes elsewhere', async () => {
  await render(<Waiting kind="code" label="Loading file" />);
  expect(busy()).toBe('true');
  await measured();
  await run(600);
  expect(canvas()?.style.opacity).toBe('1');
});

it.each([
  [
    'content',
    <Loading key="1" ready={false} kind="rows" label="Loading sessions">
      {null}
    </Loading>,
  ],
  ['content that comes elsewhere', <Waiting key="2" kind="rows" label="Loading sessions" />],
  ['the logo', <LogoWaiting key="3" label="Loading sessions" />],
])('says what it waits for only after a second, beside the busy box: %s', async (_name, node) => {
  await render(node);
  const status = find('[role="status"]');
  expect(status?.textContent).toBe('');
  expect(status?.closest('[aria-busy]')).toBeNull();
  await untilSaid('Loading sessions');
  expect(find('[role="status"]')).toBe(status);
});

it('says nothing where the name is on what is around the logo', async () => {
  await render(<LogoWaiting />);
  expect(find('[role="status"]')).toBeNull();
});

it('does not bend content that will hold a frame', async () => {
  await seen();
  await render(
    <Loading ready kind="rows" label="Loading sessions" framed>
      Rows
    </Loading>,
  );
  expect(filters()).toBe(0);
  expect(content().style.opacity).toBe('0');
  await run(260);
  expectAtRest();
});

it('ends the arrival when something around it scrolls the content away, and only then', async () => {
  await seen();
  await show(true);
  const scroll = (target: Element) =>
    act(async () => {
      target.dispatchEvent(new Event('scroll'));
    });
  const elsewhere = document.body.appendChild(document.createElement('div'));
  await scroll(elsewhere);
  elsewhere.remove();
  await scroll(find('button') as HTMLElement);
  expect(filters()).toBe(2);
  // Something above has grown, and the scroller kept its place.
  await scroll(host);
  expect(filters()).toBe(2);
  vi.spyOn(content(), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -40, 480, 320));
  await scroll(host);
  expectAtRest();
});

it('brings the logo after the same moment', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 40 }));
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return context(this as unknown as HTMLCanvasElement);
      }
    },
  );
  let address = '';
  Object.defineProperty(HTMLImageElement.prototype, 'decode', {
    configurable: true,
    async value(this: HTMLImageElement) {
      address = this.src;
    },
  });
  const home = location.href;
  history.replaceState(null, '', '/invite/token');
  await render(<LogoWaiting label="Opening terminal" />);
  await measured();
  await run(130);
  expect(paintings).toHaveLength(0);
  await run(500);
  expect(canvas()?.style.opacity).toBe('1');
  expect(paintings.length).toBeGreaterThan(0);
  // Not beside the page, which on the web can be a level down.
  expect(new URL(address).pathname).toBe('/logo.png');
  history.replaceState(null, '', home);
  Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
});

it('moves the drop of a busy control only where things may move', async () => {
  await render(<IconWorking />);
  await measured();
  expect(canvas()?.getAttribute('aria-hidden')).toBe('true');
  expect(canvas()?.style.width).toBe('16px');
  paintings = [];
  await run(200);
  expect(paintings.length).toBeGreaterThan(5);
  await act(async () => setMotionSettings({ animationsEnabled: true, reduceMotion: true }));
  paintings = [];
  await run(200);
  expect(paintings).toHaveLength(0);
  expect(win.waiting).toBe(0);
});

it('waits in spans in the middle of a text', async () => {
  await render(
    <p>
      <Waiting kind="picture" label="Loading image" inline />
    </p>,
  );
  expect(find('p')?.querySelector('div')).toBeNull();
  expect(find('.still-water__under')?.tagName).toBe('SPAN');
});
