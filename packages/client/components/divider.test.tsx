// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { Divider } from './divider';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let host: HTMLDivElement;
let root: Root | null = null;

afterEach(async () => {
  await unmount();
  host?.remove();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.restoreAllMocks();
});

async function unmount() {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
}

const spies = () => ({
  onChange: vi.fn(),
  onCommit: vi.fn(),
  onClose: vi.fn(),
  onClosing: vi.fn(),
});

function Owner({
  calls,
  value,
  closes,
}: {
  calls: ReturnType<typeof spies>;
  value: number;
  closes: boolean;
}) {
  const [size, setSize] = useState(value);
  return (
    <Divider
      label="Resize the list"
      grows="right"
      value={size}
      standard={264}
      range={() => ({ least: 180, most: 640 })}
      onChange={(next) => {
        calls.onChange(next);
        setSize(next);
      }}
      onCommit={calls.onCommit}
      onClose={closes ? calls.onClose : undefined}
      onClosing={calls.onClosing}
    />
  );
}

async function render({ value = 300, closes = false } = {}) {
  host = document.createElement('div');
  document.body.append(host);
  const calls = spies();
  root = createRoot(host);
  await act(async () => root?.render(<Owner calls={calls} value={value} closes={closes} />));
  const separator = host.querySelector<HTMLElement>('[role="separator"]');
  if (!separator) throw new Error('no separator');
  return { calls, separator };
}

async function pointer(
  target: EventTarget,
  type: string,
  clientX: number,
  buttons = 1,
  pointerId = 1,
) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, buttons });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  await act(async () => void target.dispatchEvent(event));
}

async function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  await act(async () => void target.dispatchEvent(event));
  return event;
}

async function dragged(by = 40, options?: Parameters<typeof render>[0]) {
  const rendered = await render(options);
  await pointer(rendered.separator, 'pointerdown', 500);
  await pointer(rendered.separator, 'pointermove', 500 + by);
  return rendered;
}

describe('a drag ends in exactly one commit', () => {
  const release = (el: HTMLElement) => pointer(el, 'pointerup', 540, 0);
  const endings: [string, (el: HTMLElement) => Promise<unknown>][] = [
    ['on release', release],
    ['when the pointer is cancelled', (el) => pointer(el, 'pointercancel', 540, 0)],
    ['when the capture is lost', (el) => pointer(el, 'lostpointercapture', 540, 0)],
    ['when the release never arrived', (el) => pointer(el, 'pointermove', 700, 0)],
    [
      'when the window loses focus',
      () => act(async () => void window.dispatchEvent(new FocusEvent('blur'))),
    ],
    ['when it is removed', unmount],
  ];

  it.each(endings)('%s', async (_name, end) => {
    const { calls, separator } = await dragged();
    expect(calls.onCommit).not.toHaveBeenCalled();
    await end(separator);
    // Before anything else could end it.
    expect(calls.onCommit).toHaveBeenCalledOnce();
    await release(separator);
    await pointer(separator, 'lostpointercapture', 540, 0);
    expect(calls.onCommit).toHaveBeenCalledExactlyOnceWith(340);
    expect(document.documentElement.dataset.dividing).toBeUndefined();
  });

  it('commits nothing for Escape, puts the size back and lets nothing else close', async () => {
    const { calls, separator } = await dragged();
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    const event = await press(document.body, 'Escape');
    window.removeEventListener('keydown', behind);
    await release(separator);
    expect(calls.onChange).toHaveBeenLastCalledWith(300);
    expect(calls.onCommit).not.toHaveBeenCalled();
    expect(behind).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    expect(separator.getAttribute('aria-valuenow')).toBe('300');
  });

  it('commits nothing for a press that did not move', async () => {
    const { calls, separator } = await render();
    await pointer(separator, 'pointerdown', 500);
    await pointer(separator, 'pointermove', 501);
    await pointer(separator, 'pointerup', 501, 0);
    expect(calls.onChange).not.toHaveBeenCalled();
    expect(calls.onCommit).not.toHaveBeenCalled();
  });

  it.each(['pointerup', 'pointercancel', 'lostpointercapture'])(
    'goes on after the %s of another finger',
    async (type) => {
      const { calls, separator } = await dragged();
      await pointer(separator, type, 900, 0, 2);
      expect(calls.onCommit).not.toHaveBeenCalled();
      await pointer(separator, 'pointermove', 550);
      await release(separator);
      expect(calls.onCommit).toHaveBeenCalledExactlyOnceWith(350);
    },
  );

  it('keeps going from the pressed size when the size changes from outside', async () => {
    const { calls, separator } = await render();
    await pointer(separator, 'pointerdown', 500);
    await pointer(separator, 'pointermove', 540);
    await act(async () => root?.render(<Owner calls={calls} value={600} closes={false} />));
    await pointer(separator, 'pointermove', 550);
    expect(calls.onCommit).not.toHaveBeenCalled();
    await pointer(separator, 'pointerup', 550, 0);
    expect(calls.onCommit).toHaveBeenCalledExactlyOnceWith(350);
  });
});

describe('closing under the smallest size', () => {
  it('says so, then closes on release and puts the earlier size back', async () => {
    const { calls, separator } = await dragged(-201, { closes: true });
    expect(calls.onClosing).toHaveBeenLastCalledWith(true);
    await pointer(separator, 'pointerup', 299, 0);
    expect(calls.onClose).toHaveBeenCalledOnce();
    expect(calls.onCommit).not.toHaveBeenCalled();
    expect(calls.onChange).toHaveBeenLastCalledWith(300);
    expect(calls.onClosing).toHaveBeenLastCalledWith(false);
  });

  it('is cancelled by pulling back', async () => {
    const { calls, separator } = await dragged(-201, { closes: true });
    await pointer(separator, 'pointermove', 450);
    await pointer(separator, 'pointerup', 450, 0);
    expect(calls.onClosing).toHaveBeenLastCalledWith(false);
    expect(calls.onClose).not.toHaveBeenCalled();
    expect(calls.onCommit).toHaveBeenCalledExactlyOnceWith(250);
  });

  it('does not close when the drag ends without a release', async () => {
    const { calls } = await dragged(-201, { closes: true });
    await act(async () => void window.dispatchEvent(new FocusEvent('blur')));
    expect(calls.onClose).not.toHaveBeenCalled();
    expect(calls.onCommit).toHaveBeenCalledExactlyOnceWith(180);
  });
});

describe('without a drag', () => {
  it('steps, goes to the limits and back to the standard size with keys, one commit each', async () => {
    const { calls, separator } = await render();
    for (const [key, size] of [
      ['ArrowRight', 316],
      ['Home', 180],
      ['End', 640],
      ['Enter', 264],
    ] as const) {
      calls.onCommit.mockClear();
      expect((await press(separator, key)).defaultPrevented).toBe(true);
      expect(calls.onCommit).toHaveBeenCalledExactlyOnceWith(size);
    }
    calls.onCommit.mockClear();
    expect((await press(separator, 'Escape')).defaultPrevented).toBe(false);
    expect(calls.onCommit).not.toHaveBeenCalled();
  });

  it('takes the standard size on a double click', async () => {
    const { calls, separator } = await render();
    await act(
      async () => void separator.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })),
    );
    expect(calls.onCommit).toHaveBeenCalledExactlyOnceWith(264);
  });

  it('is a focusable separator that states its size and limits', async () => {
    const { separator } = await render();
    expect(separator.tabIndex).toBe(0);
    expect(
      ['aria-label', 'aria-orientation', 'aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map(
        (name) => separator.getAttribute(name),
      ),
    ).toEqual(['Resize the list', 'vertical', '300', '180', '640']);
    expect(separator.getAttribute('aria-valuetext')).toBe('300 pixels');
  });

  it('lights up 80 ms after the pointer arrives, and at once on a press', async () => {
    const { separator } = await render();
    vi.useFakeTimers();
    try {
      await pointer(separator, 'pointerover', 500, 0);
      await act(async () => void vi.advanceTimersByTime(79));
      expect(separator.dataset.near).toBeUndefined();
      await act(async () => void vi.advanceTimersByTime(1));
      expect(separator.dataset.near).toBe('');
      await pointer(separator, 'pointerout', 900, 0);
      expect(separator.dataset.near).toBeUndefined();
      await pointer(separator, 'pointerdown', 500);
      expect(separator.dataset.near).toBe('');
      await pointer(separator, 'pointerup', 500, 0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps no listener, timer or frame at rest', async () => {
    const live = new Set<string>();
    for (const [name, target] of [
      ['window', window],
      ['document', document],
    ] as const) {
      const listeners: EventTarget = target;
      const add = listeners.addEventListener.bind(listeners);
      const remove = listeners.removeEventListener.bind(listeners);
      vi.spyOn(listeners, 'addEventListener').mockImplementation((...args) => {
        live.add(`${name} ${args[0]}`);
        add(...args);
      });
      vi.spyOn(listeners, 'removeEventListener').mockImplementation((...args) => {
        live.delete(`${name} ${args[0]}`);
        remove(...args);
      });
    }
    setMotionSettings({ animationsEnabled: false, reduceMotion: false });
    const frames = vi.spyOn(window, 'requestAnimationFrame');
    const { separator } = await render();
    live.clear();
    frames.mockClear();
    const timers = vi.spyOn(window, 'setTimeout');
    expect([...live]).toEqual([]);
    expect(frames).not.toHaveBeenCalled();

    await pointer(separator, 'pointerdown', 500);
    expect([...live]).toContain('window keydown');
    await pointer(separator, 'pointermove', 540);
    await pointer(separator, 'pointerup', 540, 0);
    await vi.waitFor(() => expect([...live]).toEqual([]));
    frames.mockClear();
    timers.mockClear();
    await act(async () => new Promise<void>((done) => queueMicrotask(done)));
    expect(frames).not.toHaveBeenCalled();
    expect(timers).not.toHaveBeenCalled();
  });
});
