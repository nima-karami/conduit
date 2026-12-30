// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { TerminalWater } from './terminal-water';

vi.mock('./loading', () => ({
  Waiting: ({ label }: { label: string }) => (
    <>
      <canvas aria-hidden="true" style={{ opacity: '0' }} />
      <span role="status">{label}</span>
    </>
  ),
}));

let host: HTMLElement;
let root: Root;
let finish: (() => void) | undefined;
let selection: (() => void) | undefined;
let selected = false;
const cancel = vi.fn();
const animate = vi.fn<HTMLElement['animate']>();
const dispose = vi.fn();
const terminal = {
  onSelectionChange(listener: () => void) {
    selection = listener;
    return { dispose };
  },
  hasSelection: () => selected,
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  finish = selection = undefined;
  selected = false;
  animate.mockReset().mockImplementation(
    () =>
      ({
        cancel,
        set onfinish(listener: () => void) {
          finish = listener;
        },
      }) as unknown as Animation,
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const water = () => host.querySelector('.terminal-water');
const paint = () => {
  const canvas = host.querySelector('canvas');
  if (canvas) canvas.style.opacity = '1';
};
const show = (phase: 'waiting' | 'output' | 'off', children?: ReactNode) =>
  act(async () =>
    root.render(
      <section>
        <textarea defaultValue="live terminal" />
        {children}
        <TerminalWater phase={phase} terminal={{ current: terminal }} />
      </section>,
    ),
  );

it('drops a quick wait before it can reveal or announce', async () => {
  await show('waiting');
  expect(water()).not.toBeNull();
  await show('output');
  expect(water()).toBeNull();
  expect(animate).not.toHaveBeenCalled();
});

it('clips only the overlay top to bottom and removes all work when done', async () => {
  await show('waiting');
  const overlay = water();
  const input = host.querySelector('textarea');
  input?.focus();
  input?.setSelectionRange(1, 4);
  paint();
  await show('output');
  expect(animate.mock.contexts).toEqual([overlay]);
  expect(animate.mock.calls[0]?.[0]).toEqual([
    { clipPath: 'inset(0% 0 0)' },
    { clipPath: 'inset(100% 0 0)' },
  ]);
  expect(document.activeElement).toBe(input);
  expect(input?.value).toBe('live terminal');
  expect([input?.selectionStart, input?.selectionEnd]).toEqual([1, 4]);
  await act(async () => finish?.());
  expect(water()).toBeNull();
  expect(dispose).toHaveBeenCalledOnce();
});

it.each(['keydown', 'pointerdown', 'click', 'wheel', 'selection'])(
  'ends the reveal on %s without consuming the event',
  async (type) => {
    await show('waiting');
    paint();
    await show('output');
    const input = host.querySelector('textarea');
    const observed = vi.fn();
    input?.addEventListener(type, observed);
    const event = new Event(type, { cancelable: true });
    await act(async () => {
      if (type === 'selection') {
        selected = true;
        selection?.();
      } else input?.dispatchEvent(event);
    });
    expect(water()).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);
    if (type !== 'selection') expect(observed).toHaveBeenCalledOnce();
  },
);

it('goes on when the terminal scrolls or resizes by itself', async () => {
  await show('waiting');
  paint();
  await show('output');
  await act(async () => host.querySelector('textarea')?.dispatchEvent(new Event('scroll')));
  await act(async () => selection?.());
  expect(water()).not.toBeNull();
  expect(cancel).not.toHaveBeenCalled();
});

it.each([
  { animationsEnabled: false, reduceMotion: false },
  { animationsEnabled: true, reduceMotion: true },
])('reveals immediately with motion settings %j', async (settings) => {
  setMotionSettings(settings);
  await show('waiting');
  paint();
  await show('output');
  expect(water()).toBeNull();
  expect(animate).not.toHaveBeenCalled();
});

it('does no work while off and stops a reveal if the pane goes away', async () => {
  await show('off');
  expect(water()).toBeNull();
  await show('waiting');
  paint();
  await show('output');
  await show('off');
  expect(water()).toBeNull();
  expect(cancel).toHaveBeenCalledOnce();
});
