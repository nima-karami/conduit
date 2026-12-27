import { log } from '../log';
import { motionLevel, onMotionLevelChange } from '../motion/allowed';
import { workerUrl } from '../worker-url';
import {
  type FromScene,
  SCENE_SCALE,
  type SceneState,
  type SceneThemeId,
  type ToScene,
} from './scene';

export interface SceneProps {
  options: Record<string, string>;
}

export interface SceneHandle {
  update(props: SceneProps): void;
  dispose(): void;
}

const INNER_FOCUS_MS = 1000;
const CLOSE_MS = 1000;

const OWN_REASONS = [
  'context lost',
  'no WebGL2',
  'this browser cannot draw off the main thread',
  'its worker failed',
];

/** The page's side of a scene: the canvas, its worker, and what the worker cannot see. */
export function mountScene(
  parent: HTMLElement,
  themeId: SceneThemeId,
  initial: SceneProps,
): SceneHandle {
  let props = initial;
  let worker: Worker | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let running = false;
  let visible = false;
  let state: SceneState;
  let said = false;
  let retry: 'unused' | 'waiting' | 'used' = 'unused';
  let poll: ReturnType<typeof setInterval> | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;

  const desired = (): SceneState => ({
    options: props.options,
    still: motionLevel() !== 'full',
  });
  const seen = () => document.visibilityState === 'visible';
  const size = () => ({
    width: Math.max(1, Math.round(parent.clientWidth * SCENE_SCALE)),
    height: Math.max(1, Math.round(parent.clientHeight * SCENE_SCALE)),
  });
  const send = (message: ToScene, transfer?: Transferable[]) =>
    worker?.postMessage(message, transfer ?? []);

  function remove() {
    canvas?.remove();
    canvas = null;
    worker = null;
    parent.dataset.scene = 'off';
  }

  function off(reason: string, lost = false) {
    worker?.terminate();
    remove();
    if (lost && retry === 'unused') retry = 'waiting';
    // The worker's reason can be an error's text: only our own are logged.
    if (!said)
      log.warn('theme', 'the scene is off', { reason: OWN_REASONS.find((own) => own === reason) });
    said = true;
  }

  function start() {
    if (
      typeof Worker === 'undefined' ||
      typeof OffscreenCanvas === 'undefined' ||
      !('transferControlToOffscreen' in HTMLCanvasElement.prototype)
    )
      return off('this browser cannot draw off the main thread');
    try {
      canvas = document.createElement('canvas');
      canvas.style.cssText = 'display:block;width:100%;height:100%';
      parent.append(canvas);
      const offscreen = canvas.transferControlToOffscreen();
      const own = new Worker(workerUrl('scene.worker.js'));
      worker = own;
      own.onmessage = ({ data }: MessageEvent<FromScene>) => {
        if (own !== worker) return;
        if (data.type === 'drawn') parent.dataset.scene = 'drawn';
        else off(data.reason, data.lost);
      };
      own.onerror = (event) => {
        event.preventDefault();
        if (own === worker) off(event.message || 'its worker failed');
      };
      parent.dataset.scene = 'starting';
      state = desired();
      visible = seen();
      running = visible && document.hasFocus();
      const first = { type: 'start', canvas: offscreen, themeId, state, running, visible } as const;
      send({ ...first, ...size() }, [offscreen]);
    } catch (error) {
      off(String(error));
    }
  }

  function sync() {
    const next = desired();
    if (!worker || (next.still === state.still && sameOptions(next.options, state.options))) return;
    state = next;
    send({ type: 'state', state });
  }

  function watch() {
    // A focused frame or guest page takes the window's events with it, so only asking tells
    // whether the app still has the focus.
    const inside = /^(IFRAME|WEBVIEW)$/.test(document.activeElement?.tagName ?? '');
    if (inside && poll === undefined) poll = setInterval(check, INNER_FOCUS_MS);
    if (!inside && poll !== undefined) {
      clearInterval(poll);
      poll = undefined;
    }
  }

  function check() {
    watch();
    const nowVisible = seen();
    const nowRunning = nowVisible && document.hasFocus();
    if (nowRunning === running && nowVisible === visible) return;
    running = nowRunning;
    visible = nowVisible;
    send({ type: 'run', running, visible });
  }

  function onVisibility() {
    if (retry === 'waiting' && seen()) {
      retry = 'used';
      start();
    } else check();
  }

  // During `blur` the document can still claim the focus that a frame is about to take.
  function onFocusChange() {
    clearTimeout(settle);
    settle = setTimeout(check);
  }

  const resizes = new ResizeObserver(() => send({ type: 'resize', ...size() }));
  resizes.observe(parent);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocusChange);
  window.addEventListener('blur', onFocusChange);
  const unsubscribe = onMotionLevelChange(sync);
  start();

  return {
    update(next) {
      props = next;
      sync();
    },
    dispose() {
      resizes.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocusChange);
      window.removeEventListener('blur', onFocusChange);
      unsubscribe();
      clearInterval(poll);
      clearTimeout(settle);
      retry = 'used';
      const last = worker;
      if (last) {
        send({ type: 'dispose' });
        // It closes itself once it has freed the context; this stops one that cannot.
        setTimeout(() => last.terminate(), CLOSE_MS);
      }
      remove();
      delete parent.dataset.scene;
    },
  };
}

function sameOptions(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}
