// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ImageDiff } from '../../webview/components/image-diff';
import { ImageStage } from '../../webview/components/image-stage';
import { usePanZoomStage } from '../../webview/use-pan-zoom-stage';

/**
 * `ready` and the snap-to-fit are the two things the reset clears, and both used to be
 * keyed on dependencies that a reset does not move. A consumer that changes `resetKey`
 * while its content stays the same size (the same `natural` object, or a same-sized
 * replacement) got a stage stuck at `opacity: 0` — visible controls and caption over
 * nothing — and a zoom stuck at 100%. `ImageStage` only escapes it by nulling `natural`
 * in the same commit, which is a property of the consumer, not of this hook.
 *
 * jsdom lays nothing out, so the stage's measured size is stubbed below; everything else
 * (effect order, dependency arrays, the reset) is the real hook.
 */

const STAGE = { w: 800, h: 600 };
// Twice the stage on both axes, so a correct fit is 0.5 and a lost one reads as 1.
const NATURAL = { w: 1600, h: 1200 };

let latest: { ready: boolean; zoom: number };

function Probe({ resetKey }: { resetKey: string }): ReactNode {
  const stage = usePanZoomStage(NATURAL, { resetKey });
  latest = { ready: stage.ready, zoom: stage.zoom };
  return createElement('div', { ref: stage.stageRef });
}

let root: Root | null = null;

async function render(resetKey: string) {
  await act(async () => {
    root?.render(createElement(Probe, { resetKey }));
  });
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  for (const [prop, value] of [
    ['clientWidth', STAGE.w],
    ['clientHeight', STAGE.h],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, { get: () => value, configurable: true });
  }
});

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
});

describe('usePanZoomStage — readiness across a reset', () => {
  it('returns to ready and to fit when resetKey changes but the content does not', async () => {
    root = createRoot(document.createElement('div'));
    await render('a');
    expect(latest).toEqual({ ready: true, zoom: 0.5 });

    await render('b');
    expect(latest.ready).toBe(true);
    expect(latest.zoom).toBe(0.5);
  });

  it('stays ready across several consecutive resets', async () => {
    root = createRoot(document.createElement('div'));
    for (const key of ['a', 'b', 'c', 'd']) {
      await render(key);
      expect(latest.ready).toBe(true);
    }
  });
});

function PendingStage({ inline }: { inline: boolean }): ReactNode {
  const { stageRef } = usePanZoomStage(null, {
    wheelRequiresModifier: () => inline,
  });
  return createElement('div', { ref: stageRef });
}

it('reserves early wheel zoom except for unmodified Review scrolling', async () => {
  const container = document.createElement('div');
  root = createRoot(container);
  for (const inline of [false, true]) {
    await act(async () => root?.render(createElement(PendingStage, { inline })));
    const stage = container.firstElementChild;
    for (const options of [{}, { ctrlKey: true }, { metaKey: true }]) {
      const wheel = new WheelEvent('wheel', { ...options, cancelable: true });
      stage?.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(!inline || !!options.ctrlKey || !!options.metaKey);
    }
  }
});

it('reserves R for unmodified rotation in standalone images and comparisons', async () => {
  const container = document.createElement('div');
  root = createRoot(container);
  const src =
    'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E';
  for (const viewer of [
    createElement(ImageStage, { label: 'An image', src }),
    createElement(ImageDiff, {
      doc: {
        path: 'image.svg',
        binary: true,
        head: '',
        work: '',
        image: { status: 'added', work: { dataUrl: src, bytes: 64 } },
      },
    }),
  ]) {
    await act(async () => root?.render(viewer));
    const stage = container.querySelector('[role="img"]');
    expect(stage).not.toBeNull();
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, {}]) {
      const event = new KeyboardEvent('keydown', {
        ...options,
        key: 'r',
        cancelable: true,
        bubbles: true,
      });
      await act(async () => {
        stage?.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(Object.keys(options).length === 0);
    }
  }
});
