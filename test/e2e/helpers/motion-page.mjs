// What a page is told before it loads, for scenarios that look at motion. Both run in the page.

/** The test machines draw without a GPU, where nothing moves. */
export const pretendGpu = () => {
  window.__terms = {};
  window.__contexts = [];
  // A slow machine may be through with a move before a test can look, so every canvas is noted.
  window.__drawn = new Set();
  new MutationObserver((changes) => {
    for (const { addedNodes } of changes)
      for (const node of addedNodes)
        if (node instanceof HTMLCanvasElement && node.dataset.motion)
          window.__drawn.add(node.dataset.motion);
  }).observe(document, { childList: true, subtree: true });
  const { getContext } = HTMLCanvasElement.prototype;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    const own = type === 'webgl2' ? { ...options, failIfMajorPerformanceCaveat: false } : options;
    const context = getContext.call(this, type, own);
    if (type === 'webgl2' && context) window.__contexts.push(context);
    return context;
  };
  const { getParameter } = WebGL2RenderingContext.prototype;
  const UNMASKED_RENDERER = 0x9246;
  WebGL2RenderingContext.prototype.getParameter = function (name) {
    return name === UNMASKED_RENDERER ? 'A graphics card' : getParameter.call(this, name);
  };
};

/**
 * A clock that can be stopped, or a slow machine is through with a move before anyone looks.
 * `__hold` stops it, `__tick(ms)` lets it run on, `__free` gives the page its own back.
 */
export const stoppableClock = () => {
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const real = performance.now.bind(performance);
  const FRAME_MS = 8;
  let held = false;
  let now = 0;
  let waiting = new Map();
  let ids = 1e9;
  const take = () => {
    const due = [...waiting.values()];
    waiting = new Map();
    return due;
  };
  performance.now = () => (held ? now : real());
  window.requestAnimationFrame = (callback) => {
    if (!held) return request(callback);
    waiting.set(++ids, callback);
    return ids;
  };
  window.cancelAnimationFrame = (id) => {
    if (!waiting.delete(id)) cancel(id);
  };
  window.__hold = () => {
    now = real();
    held = true;
  };
  window.__tick = (ms) => {
    for (let t = 0; t < ms; t += FRAME_MS) {
      now += FRAME_MS;
      for (const callback of take()) callback(now);
    }
  };
  window.__free = () => {
    held = false;
    for (const callback of take()) request(callback);
  };
};
