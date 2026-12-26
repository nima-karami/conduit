import { vi } from 'vitest';
import type { Box } from './piece';

const FRAME_MS = 1000 / 60;

/** A window whose layout, frames and clock are the test's: jsdom has none of them. */
export function fakeWindow() {
  const boxes = new Map<Element, Box>();
  /** A copy is laid out as its original was when it last had a place. */
  const laid = new WeakMap<Element, Box>();
  const observers = new Set<{ asked: Set<Element>; look: () => void }>();
  let frames = new Map<number, FrameRequestCallback>();
  let ids = 0;
  let now = 1000;
  let isHidden = false;
  let reduced = false;

  class FakeResizeObserver {
    private readonly own: { asked: Set<Element>; look: () => void };
    constructor(callback: () => void) {
      this.own = { asked: new Set(), look: callback };
      observers.add(this.own);
    }
    observe(element: Element) {
      this.own.asked.add(element);
    }
    unobserve(element: Element) {
      this.own.asked.delete(element);
    }
    disconnect() {
      observers.delete(this.own);
    }
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++ids, callback);
    return ids;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => void frames.delete(id));
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return reduced && query.includes('reduced-motion');
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => isHidden);
  const { cloneNode } = Node.prototype;
  vi.spyOn(Node.prototype, 'cloneNode').mockImplementation(function (this: Node, deep) {
    const copy = cloneNode.call(this, deep);
    if (deep && this instanceof Element && copy instanceof Element) {
      const copies = [copy, ...copy.querySelectorAll('*')];
      for (const [i, element] of [this, ...this.querySelectorAll('*')].entries()) {
        const box = laid.get(element);
        if (box) boxes.set(copies[i], box);
      }
    }
    return copy;
  });
  const rect = (element: Element) => {
    const [left, top, right, bottom] = (element.isConnected && boxes.get(element)) || [0, 0, 0, 0];
    return new DOMRect(left, top, right - left, bottom - top);
  };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return rect(this);
  });
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    const own = rect(this);
    return (own.width > 0 ? [own] : []) as unknown as DOMRectList;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return { canvas: this } as never;
  });

  return {
    /** The element's place; a page that lays itself out anew says so with `layout`. */
    put(element: Element, box: Box) {
      boxes.set(element, box);
      if (box[2] > box[0]) laid.set(element, box);
    },
    /** What a browser does between a change and its paint. */
    layout() {
      for (const { asked, look } of [...observers]) {
        if (!asked.size) continue;
        asked.clear();
        look();
      }
    },
    frame() {
      now += FRAME_MS;
      const due = frames;
      frames = new Map();
      for (const callback of due.values()) callback(now);
    },
    run(ms: number) {
      for (let at = 0; at < ms; at += FRAME_MS) this.frame();
    },
    /** Frames that have been asked for. */
    get waiting() {
      return frames.size;
    },
    hide(hidden: boolean) {
      isHidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    reduceMotion(on: boolean) {
      reduced = on;
    },
  };
}
export type FakeWindow = ReturnType<typeof fakeWindow>;
