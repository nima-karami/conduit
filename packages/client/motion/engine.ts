import { log } from '../log';
import { motionAllowed } from './allowed';
import type { Scrolls } from './content';
import { DialogLayer } from './dialog-layer';
import { FloatingLayer, ViewLayer } from './floating-layer';
import { type Found, find } from './found';
import type { Layer } from './layer';
import { PageLayer } from './page-layer';
import { PourLayer, type Press } from './pour-layer';
import { takeRemovals } from './removals';
import { createRenderer, MAX_SHAPES, type Renderer } from './shapes';
import { type Surface, type SurfaceLayer, watchSurfaces } from './surfaces';
import { ToastLayer } from './toast-layer';
import { Travel } from './travel';

const MAX_STEP_S = 0.05;

/** A panel being dragged wider follows the pointer, and nothing else. */
const beingDragged = () => !!document.querySelector('body.resizing, [data-resizing]');

const change = (layer: Layer, next: ReadonlyMap<string, Found>) => layer.change(next);
const leave = (layer: Layer, surface: Surface) => layer.leaving(surface);
const forget = (layer: Layer, id: string) => layer.forget(id);
function paint(layer: Layer, renderer: Renderer) {
  if (layer.moving) layer.paint(renderer);
}
function advance(layer: Layer, seconds: number) {
  if (!layer.moving) return;
  layer.step(seconds);
  if (!layer.moving) layer.release();
}

/** Moves the surfaces from where they were to where the page puts them, whenever it does. */
export function startMotion(host: HTMLElement): () => void {
  const scrolls: Scrolls = new WeakMap();
  const page = new PageLayer('page', host, scrolls);
  const bar = new FloatingLayer('bar', host, scrolls);
  const view = new ViewLayer(page, host, scrolls);
  const toast = new ToastLayer(host, scrolls);
  let press: Press | null = null;
  const layers = {
    page,
    bar,
    dialog: new DialogLayer(host, scrolls),
    toast,
    menu: new FloatingLayer('menu', host, scrolls),
    pour: new PourLayer(() => press, host, scrolls),
    view,
  } satisfies Record<SurfaceLayer, Layer>;
  const all = Object.entries(layers) as [SurfaceLayer, Layer][];
  const travel = new Travel(scrolls);
  const surfaces = new Set<Surface>();
  let renderer: Renderer | null = null;
  let retry: 'unused' | 'waiting' | 'used' = 'unused';
  let frame = 0;
  let last = 0;
  /** What is known of the page is out of date, so there is nothing to move from. */
  let blind = true;
  let size = '';

  const windowSize = () => `${window.innerWidth} ${window.innerHeight} ${window.devicePixelRatio}`;
  const isMoving = () => travel.moving || all.some(([, one]) => one.moving);

  function finish() {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const [, one] of all) one.release();
    travel.stop();
    renderer?.rest();
  }

  /** After layout and before paint, so what changed is never seen before it moves. */
  function look() {
    page.settle();
    const found = new Map<SurfaceLayer, Map<string, Found>>(all.map(([name]) => [name, new Map()]));
    for (const surface of surfaces) {
      const one = find(surface);
      if (one) found.get(surface.spec.layer)?.set(surface.spec.id, one);
    }
    const now = windowSize();
    const still =
      !renderer || blind || now !== size || document.hidden || !motionAllowed() || beingDragged();
    blind = false;
    size = now;
    if (still) finish();
    const bars = found.get('bar') as Map<string, Found>;
    const lent = new Map<string, Found>();
    for (const { surface } of bars.values()) {
      const { joined } = surface.spec;
      const host = joined && !bars.has(joined) && found.get('page')?.get(joined);
      if (joined && host) lent.set(joined, host);
    }
    bar.lend(lent);
    for (const [name, one] of all) {
      const next = found.get(name) as Map<string, Found>;
      if (still || next.size > MAX_SHAPES) one.rest(next);
      else if (change(one, next) && name === 'page') {
        for (const element of page.left) travel.leaving(element);
        travel.turn();
      }
    }
    travel.forget();
    run();
  }

  function run() {
    if (!renderer || !isMoving()) return;
    renderer.measure();
    draw();
    if (frame || !renderer) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function draw() {
    if (!renderer) return;
    try {
      for (const [, one] of all) paint(one, renderer);
    } catch (error) {
      off(error);
    }
  }

  function tick(now: number) {
    frame = 0;
    if (!motionAllowed()) return finish();
    const seconds = Math.min(MAX_STEP_S, Math.max(0, (now - last) / 1000));
    last = now;
    for (const [, one] of all) advance(one, seconds);
    travel.step(seconds);
    if (!isMoving()) return finish();
    draw();
    if (renderer) frame = requestAnimationFrame(tick);
  }

  function off(reason: unknown) {
    // The one string here that is ours.
    log.warn(
      'motion',
      'panels do not move',
      reason === 'context lost' ? { reason } : { error: reason },
    );
    const last = renderer;
    renderer = null;
    finish();
    last?.dispose();
  }

  function start() {
    try {
      const own = createRenderer(() => {
        if (own !== renderer) return;
        if (retry === 'unused') retry = 'waiting';
        off('context lost');
      });
      renderer = own;
    } catch (error) {
      off(error);
    }
  }

  function onVisibility() {
    if (document.hidden) return finish();
    // The page may have changed unseen.
    blind = true;
    if (retry === 'waiting') {
      retry = 'used';
      start();
    }
    look();
  }
  const onScroll = ({ target }: Event) => {
    if (target instanceof Element) scrolls.set(target, target.scrollTop);
  };

  const onPress = ({ clientX, clientY }: MouseEvent) => {
    press = { x: clientX, y: clientY, at: performance.now() };
  };
  const onKey = () => {
    press = null;
  };

  const sizes = new ResizeObserver(look);
  /** An observer reports what it has just been given, once, after the next layout. */
  const ask = (element: HTMLElement) => {
    sizes.unobserve(element);
    sizes.observe(element);
  };
  start();
  const stopWatching = watchSurfaces({
    added(surface) {
      surfaces.add(surface);
      surface.element.dataset.surface = surface.spec.id;
      ask(surface.element);
    },
    removed(surface) {
      surfaces.delete(surface);
      const { id, layer, home } = surface.spec;
      if (layer === 'view' && ![...surfaces].some(({ spec }) => spec.id === home)) {
        // It leaves with its panel, and is on that panel's copy already.
        forget(view, id);
      } else if (renderer && !document.hidden && motionAllowed()) {
        leave(layers[layer], surface);
        if (layer === 'page') travel.leaving(surface.element);
      }
      sizes.unobserve(surface.element);
      delete surface.element.dataset.surface;
      ask(document.documentElement);
    },
    changed: (surface) => ask(surface.element),
  });
  const canMove = () => !!renderer && !blind && !document.hidden && motionAllowed();
  const stopRemovals = takeRemovals({
    drain(row) {
      if (!canMove()) return false;
      toast.drain(row);
      run();
      return true;
    },
    restore(id, box, radius) {
      if (!canMove() || !toast.restore(id, box, radius)) return false;
      run();
      return true;
    },
  });
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  document.addEventListener('pointerdown', onPress, true);
  document.addEventListener('keydown', onKey, true);

  return () => {
    stopWatching();
    stopRemovals();
    sizes.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('scroll', onScroll, { capture: true });
    document.removeEventListener('pointerdown', onPress, true);
    document.removeEventListener('keydown', onKey, true);
    const last = renderer;
    renderer = null;
    finish();
    last?.dispose();
    for (const { element } of surfaces) delete element.dataset.surface;
  };
}
