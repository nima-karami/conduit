// Draws the entrance on the live page: the panels on a canvas behind it, and the page's own elements
// uncovered on them. At its end the page is as if it had never been.
import { drawLogo, loadLogo } from '../loading/logo';
import { log } from '../log';
import { motionAllowed } from '../motion/allowed';
import { find } from '../motion/found';
import { play } from '../motion/frames';
import { createRenderer } from '../motion/shapes';
import { type Surface, standing, watchSurfaces } from '../motion/surfaces';
import { Entrance, type Mark, type Place, type Surfacing } from './entrance';

const COVERS = ['mask-image', 'filter', 'translate', 'opacity'];

const onPage = ({ spec: { layer } }: Surface) => layer === 'page' || layer === 'bar';

/** Where the page has its panels and tabs now, without the rise they are still making. */
function look(rise: ReadonlyMap<HTMLElement, number>): Map<string, Place> {
  const places = new Map<string, Place>();
  for (const surface of standing()) {
    const { id, joined, bare } = surface.spec;
    const found = !bare && onPage(surface) && find(surface);
    if (!found) continue;
    const up = rise.get(surface.element) ?? 0;
    const [left, top, right, bottom] = found.panel;
    const box = [left, top - up, right, bottom - up] as const;
    places.set(id, { id, box, radius: found.radius, ...(joined && { on: joined }) });
  }
  return places;
}

const centre = ({ left, top, width, height }: DOMRect): Mark => ({
  x: left + width / 2,
  y: top + height / 2,
  size: width,
});

function uncover({ style }: HTMLElement, one: Surfacing) {
  if (one.complete) {
    for (const name of COVERS) style.removeProperty(name);
    return;
  }
  if (one.opacity === null) {
    const way = one.across ? 'to right' : 'to bottom';
    style.maskImage = `linear-gradient(${way}, #000 ${one.full.toFixed(1)}px, transparent ${one.edge.toFixed(1)}px)`;
  } else style.opacity = one.opacity.toFixed(3);
  style.filter = one.blur > 0.05 ? `blur(${one.blur.toFixed(2)}px)` : '';
  style.translate = one.rise > 0.05 ? `0 ${one.rise.toFixed(2)}px` : '';
}

function release(element: HTMLElement) {
  for (const name of COVERS) element.style.removeProperty(name);
  delete element.dataset.surface;
  delete element.dataset.moving;
}

/**
 * Plays it and calls `end`, which takes the start screen away. False, with nothing changed, where
 * this page has no entrance.
 */
export async function playEntrance(screen: HTMLElement, end: () => void): Promise<boolean> {
  const picture = screen.querySelector('img');
  if (!picture) return false;
  const logo = await loadLogo(picture);
  if (document.hidden || !motionAllowed()) return false;
  const rise = new Map<HTMLElement, number>();
  const first = look(rise);
  const bar = standing().find(({ spec }) => spec.id === 'app');
  const home = bar?.element.querySelector('.topbar__logo');
  if (!first.has('app') || !home) return false;

  let lost = false;
  const renderer = createRenderer(() => {
    lost = true;
  });
  const canvas = document.createElement('canvas');
  const out = canvas.getContext('2d');
  if (!out) {
    renderer.dispose();
    return false;
  }
  canvas.dataset.entrance = '';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText =
    'position:fixed;inset:0;width:100vw;height:100vh;margin:0;pointer-events:none;z-index:-1';

  const from = { ...centre(picture.getBoundingClientRect()), size: picture.offsetWidth };
  const entrance = new Entrance(
    [...first.values()],
    from,
    centre(home.getBoundingClientRect()),
    window.innerWidth,
  );

  const mark = document.createElement('canvas');
  mark.setAttribute('aria-hidden', 'true');
  const since = Number(screen.dataset.since) || null;
  const waited = since
    ? Math.max(0, (performance.timeOrigin + performance.now() - since) / 1000)
    : 0;
  const carry = (seconds: number) => {
    const pose = entrance.logo();
    mark.style.opacity = String(pose.opacity);
    if (pose.opacity === 0) return;
    drawLogo(mark, logo, pose.size, waited + seconds, {
      amp: since ? pose.amp : 0,
      box: from.size,
      stretch: pose.stretch,
      angle: pose.angle,
      scale: window.devicePixelRatio,
    });
    const half = Number.parseFloat(mark.style.width) / 2;
    mark.style.transform = `translate(${(pose.x - half).toFixed(3)}px, ${(pose.y - half).toFixed(3)}px)`;
  };

  const held = new Map<HTMLElement, string>();
  const hold = (surface: Surface) => {
    if (!onPage(surface)) return;
    const { element, spec } = surface;
    held.set(element, spec.id);
    element.dataset.surface = spec.id;
    element.dataset.moving = '';
    element.style.opacity = '0';
  };
  const drop = ({ element }: Surface) => {
    if (held.delete(element)) release(element);
    rise.delete(element);
  };

  let began: number | null = null;
  let last = 0;
  function frame(): boolean {
    const now = performance.now();
    began ??= now;
    const seconds = (now - began) / 1000;
    entrance.step(seconds - last, look(rise));
    last = seconds;
    if (lost || entrance.over || !motionAllowed()) return false;
    renderer.draw(out as CanvasRenderingContext2D, entrance.shapes());
    for (const [element, id] of held) {
      const length = id === 'app' ? element.offsetWidth : element.offsetHeight;
      const surfacing = entrance.surfacing(id, length);
      element.style.opacity = '';
      uncover(element, surfacing);
      rise.set(element, surfacing.complete ? 0 : surfacing.rise);
    }
    carry(seconds);
    return true;
  }

  renderer.measure();
  document.body.append(canvas);
  // New panels are hidden before they are first painted.
  const unwatch = watchSurfaces({ added: hold, removed: drop, changed: () => {} });
  screen.append(mark);
  screen.dataset.entrance = '';
  // The worker's logo goes in the same task in which this one is first drawn.
  screen.dispatchEvent(new Event('end'));
  picture.style.visibility = 'hidden';
  for (const worker of screen.querySelectorAll('canvas[data-waiting]')) worker.remove();

  let stop: (() => void) | null = null;
  const resized = () => stop?.();
  const finish = () => {
    window.removeEventListener('resize', resized);
    unwatch();
    for (const element of held.keys()) release(element);
    held.clear();
    canvas.remove();
    // The motion engine takes it as soon as the start is over.
    if (lost || !motionAllowed()) renderer.dispose();
    else renderer.handOn();
    end();
  };
  const step = () => {
    try {
      return frame();
    } catch (error) {
      log.warn(
        'renderer',
        `start: entrance ended (${error instanceof Error ? error.name : typeof error})`,
      );
      return false;
    }
  };
  if (!step()) {
    finish();
    return true;
  }
  window.addEventListener('resize', resized);
  stop = play(step, finish);
  return true;
}
