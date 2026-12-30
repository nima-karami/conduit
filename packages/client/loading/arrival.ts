// One place that waits: the skeleton under water, the landing of the content, and rest. No React.
// It comes on demand, with all the drawing code.
import { log } from '../log';
import { motionAllowed, motionLevel } from '../motion/allowed';
import { inSteps } from '../motion/frames';
import { halt, type Mover, move } from './clock';
import { drawDrop } from './drop';
import { drawLevel } from './level';
import { drawLogo, type Logo, loadLogo } from './logo';
import { clamp, ramp } from './ramp';
import { type Kind, skeleton } from './skeleton';
import { BEND, type BendMap, bendFilter, Water } from './water';

/** Seconds of waiting before anything is drawn, and in which the look then fades in. */
const DELAY = 0.15;
const COME = 0.3;
/** A look fainter than this wasn't seen: what arrives now just stands there. */
const SEEN = 0.1;
/** Seconds after the content is there: the skeleton melts until MELT, the content is seen from
    RISE, all is still at LAND. */
const MELT = 0.32;
const RISE = 0.27;
const LAND = 1.12;
/** The arrival where nothing may bend: the look leaves in one half, the content comes in the other. */
const FADE = 0.2;
/** Waiting water is drawn this often a second. */
const DRAWS = 30;
/** What ends an arrival: the person wants the content now. */
const WANTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
const LISTEN = { capture: true, passive: true } as const;

/** Bending water, a cross-fade, or nothing that takes time. */
function motion(): 'water' | 'fade' | 'none' {
  if (motionAllowed()) return 'water';
  return motionLevel() === 'off' ? 'none' : 'fade';
}

const come = (age: number) =>
  motion() === 'none' ? Number(age >= DELAY) : ramp(DELAY, DELAY + COME, age);

const measured = new Map<Element, (width: number, height: number) => void>();
let observer: ResizeObserver | null = null;

/** One observer for all places. */
function measure(element: Element, resized: (width: number, height: number) => void): () => void {
  observer ??= new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      measured.get(target)?.(Math.round(contentRect.width), Math.round(contentRect.height));
    }
  });
  measured.set(element, resized);
  observer.observe(element);
  return () => {
    measured.delete(element);
    observer?.unobserve(element);
    if (measured.size) return;
    observer?.disconnect();
    observer = null;
  };
}

interface Arriving {
  content: HTMLElement;
  water: Water;
  done: () => void;
  age: number;
  /** Where the content stood in the window. */
  top: number;
  /** Null where the content only fades. */
  bent: { map: BendMap; filter: ReturnType<typeof bendFilter> } | null;
}

class Place implements Mover {
  private readonly canvas = document.createElement('canvas');
  private readonly unmeasure: () => void;
  /** Made when there is something to show: most loads are over before that. */
  private water: Water | null = null;
  private width = 0;
  private height = 0;
  private arriving: Arriving | null = null;
  private opacity = 0;
  private due = 0;
  private drawn = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly kind: Kind,
    /** Seconds it has waited. */
    private age: number,
  ) {
    this.canvas.style.opacity = '0';
    host.append(this.canvas);
    this.unmeasure = measure(host, this.resize);
    move(this);
  }

  private resize = (width: number, height: number): void => {
    if (width === this.width && height === this.height) return;
    if (this.arriving) {
      this.finish();
      return;
    }
    if (!width || !height) return;
    this.width = width;
    this.height = height;
    if (this.water) {
      this.build();
      if (this.opacity) this.paint(0);
    }
    move(this);
  };

  private build(): Water {
    const { width, height } = this;
    const time = this.water?.time;
    this.water = new Water(width, height, skeleton(this.kind, width, height));
    if (time !== undefined) this.water.time = time;
    this.drawn = false;
    this.due = 0;
    return this.water;
  }

  private fade(opacity: number): void {
    if (opacity === Number(this.canvas.style.opacity)) return;
    this.canvas.style.opacity = String(opacity);
  }

  /** A frame of the waiting look. False once it stands still. */
  private paint(seconds: number): boolean {
    const water: Water | null = this.water;
    if (!water) return false;
    if (motion() !== 'water') {
      if (!this.drawn) water.draw(this.canvas, 0, 0.35, 1);
      this.drawn = true;
      return this.opacity < 1;
    }
    water.time += seconds;
    this.due -= seconds;
    if (this.due <= 0) {
      this.due = Math.max(0, this.due + 1 / DRAWS);
      water.draw(this.canvas, 1, 1, 1);
      this.drawn = true;
    }
    return true;
  }

  step(seconds: number): boolean {
    if (this.arriving) return this.land(this.arriving, seconds);
    this.age += seconds;
    // Without a box there is nothing to draw until it is measured.
    if (this.age < DELAY) return true;
    if (!this.water) {
      if (!this.width) return false;
      this.build();
    }
    this.opacity = this.kind === 'terminal' && motionLevel() !== 'full' ? 1 : come(this.age);
    this.fade(this.opacity);
    return this.opacity === 0 || this.paint(seconds);
  }

  /** The content is there. Returns what takes the arrival back, for content that leaves again. */
  arrive(content: HTMLElement, done: () => void, framed: boolean): () => void {
    // A box as high as its content has changed by now, and the observer hasn't said so yet.
    this.resize(this.host.clientWidth, this.host.clientHeight);
    const how = motion();
    const water: Water | null = this.water;
    if (this.opacity < SEEN || how === 'none' || !water) {
      this.remove();
      done();
      return () => {};
    }
    let bent: Arriving['bent'] = null;
    if (how === 'water' && !framed && !content.querySelector('iframe, webview')) {
      const map = water.map(water.time + 0.5);
      bent = { map, filter: bendFilter(water.width, water.height, map) };
    }
    const { top } = content.getBoundingClientRect();
    const arriving: Arriving = { content, water, done, age: 0, top, bent };
    this.arriving = arriving;
    content.style.opacity = '0';
    for (const type of WANTS) content.addEventListener(type, this.finish, LISTEN);
    document.addEventListener('scroll', this.scrolled, LISTEN);
    move(this);
    return () => {
      if (this.arriving !== arriving) return;
      this.release();
      this.age = 0;
      this.opacity = 0;
      this.drawn = false;
      this.fade(0);
      move(this);
    };
  }

  private land(arriving: Arriving, seconds: number): boolean {
    const { content, water, bent } = arriving;
    arriving.age += seconds;
    const { age } = arriving;
    if (age >= (bent ? LAND : FADE)) {
      this.finish();
      return false;
    }
    if (!bent) {
      this.fade(this.opacity * (1 - ramp(0, FADE / 2, age)));
      content.style.opacity = String(ramp(FADE / 2, FADE, age));
      return true;
    }
    const melt = ramp(0, MELT, age);
    const left = 1 - clamp((age - RISE) / (LAND - RISE));
    const risen = ramp(RISE, 0.62, age);
    water.time += seconds * (1 - 0.75 * ramp(0, LAND, age));
    // One after the other, so that bars and text never lie over each other.
    if (age > RISE) {
      content.style.opacity = String(risen);
      content.style.filter = bent.filter.bend(
        bent.map.scale * 1.7 * left ** 3,
        8 * left ** 4,
        BEND * 3.4 * left ** 3,
      );
    }
    this.fade(this.opacity * (1 - risen));
    if (risen < 1) water.draw(this.canvas, 1, 1, 1 - 0.65 * melt, melt);
    return true;
  }

  /** Takes everything off the content. */
  private release(): void {
    if (!this.arriving) return;
    const { content, bent } = this.arriving;
    this.arriving = null;
    for (const type of WANTS) content.removeEventListener(type, this.finish, LISTEN);
    document.removeEventListener('scroll', this.scrolled, LISTEN);
    content.style.removeProperty('opacity');
    content.style.removeProperty('filter');
    if (!content.getAttribute('style')) content.removeAttribute('style');
    bent?.filter.remove();
  }

  /** Rest: no canvas, no filter, nothing on the content. */
  remove(): void {
    halt(this);
    this.release();
    this.unmeasure();
    this.canvas.remove();
  }

  /** Only the box that waited is drawn: what a scroller around it brings into view would be cut off.
      A scroller that only keeps its place, because something above has grown, brings nothing. */
  private scrolled = ({ target }: Event): void => {
    if (!this.arriving) return;
    const { content, top } = this.arriving;
    if (!(target instanceof Node) || target === content || !target.contains(content)) return;
    if (Math.abs(content.getBoundingClientRect().top - top) > 1) this.finish();
  };

  /** Ends an arrival at once. */
  finish = (): void => {
    if (!this.arriving) return;
    const { done } = this.arriving;
    this.remove();
    done();
  };
}

export type { Place };

/** `since`: when the waiting began, as `performance.now()` tells it. */
export function createPlace(host: HTMLElement, kind: Kind, since: number): Place {
  return new Place(host, kind, Math.min(DELAY, (performance.now() - since) / 1000));
}

/** A number: that far. 'rising': no number is known, and it fills as a wait goes on. Null: it sways. */
export type Share = number | 'rising' | null;

/** How far 'rising' goes, and where it stands where nothing moves. */
const RISEN = 0.9;
const RISEN_STILL = 0.5;
/** The spring of the fill: stiffness and damping. */
const FILL = [46, 11] as const;

/** Water that fills `host` from the left, after the same pause as every look. */
export function createLevel(host: HTMLElement, since: number) {
  const canvas = document.createElement('canvas');
  canvas.style.opacity = '0';
  host.append(canvas);
  let share: Share = null;
  let age = Math.min(DELAY, (performance.now() - since) / 1000);
  let shown = 0;
  let speed = 0;
  let known = 0;
  let opacity = 0;
  let leaving: { age: number; from: number; opacity: number; done: () => void } | null = null;

  function remove(): void {
    halt(mover);
    canvas.remove();
  }
  function end(done: () => void): void {
    leaving = null;
    remove();
    done();
  }

  function goal(still: boolean): number {
    if (typeof share === 'number') return share;
    if (share === null) return 0;
    return still ? RISEN_STILL : RISEN * (1 - Math.exp(-(age - DELAY) / 0.9));
  }

  function fill(seconds: number, still: boolean): void {
    const target = goal(still);
    if (still) {
      shown = target;
      known = Number(share !== null);
      return;
    }
    const [stiffness, damping] = FILL;
    inSteps(seconds, (part) => {
      speed += (stiffness * (target - shown) - damping * speed) * part;
      shown = clamp(shown + speed * part);
    });
    known = share === null ? 0 : Math.min(1, known + seconds / COME);
  }

  function draw(still: boolean): void {
    const { clientWidth: width, clientHeight: height } = host;
    const context = canvas.getContext('2d');
    if (!context || !width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    const [wide, tall] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas.width !== wide || canvas.height !== tall) {
      canvas.width = wide;
      canvas.height = tall;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawLevel(context, width, height, { share: shown, known, time: age, moving: !still });
    canvas.style.opacity = String(opacity);
  }

  const mover: Mover = {
    step(seconds) {
      age += seconds;
      if (age < DELAY) return true;
      const still = motion() !== 'water';
      fill(seconds, still);
      if (!leaving) opacity = come(age);
      else {
        leaving.age += seconds;
        // The last of the fill runs out to the end of the bar as the water leaves.
        if (share !== null) shown = leaving.from + (1 - leaving.from) * ramp(0, 0.2, leaving.age);
        opacity = leaving.opacity * (1 - ramp(0.14, 0.46, leaving.age));
        if (leaving.age >= 0.46) {
          end(leaving.done);
          return false;
        }
      }
      draw(still);
      return !still || opacity < 1;
    },
    finish() {
      if (leaving) end(leaving.done);
    },
  };
  move(mover);

  return {
    set(next: Share): void {
      share = next;
      leaving = null;
      move(mover);
    },
    /** The load is over. */
    finish(done: () => void): void {
      if (motion() !== 'water' || opacity < SEEN) {
        end(done);
        return;
      }
      leaving = { age: 0, from: shown, opacity, done };
      move(mover);
    },
    remove,
  };
}

/** The app bar's picture. On the web a page may be a level down (/invite/…); Desktop's is a file. */
const markPath = () => (location.protocol === 'file:' ? './logo.png' : '/logo.png');
let mark: Promise<Logo> | null = null;
function loadMark(): Promise<Logo> {
  mark ??= (async () => {
    const image = new Image();
    image.src = markPath();
    await image.decode();
    return loadLogo(image);
  })().catch((error) => {
    mark = null;
    throw error;
  });
  return mark;
}

/** The logo that waits, after the same pause as every look. Returns what removes it. */
export function createLogo(host: HTMLElement, size: number, since: number): () => void {
  const canvas = document.createElement('canvas');
  canvas.style.opacity = '0';
  // Takes no room until the first drawing sizes it.
  canvas.width = canvas.height = 0;
  let logo: Logo | null = null;
  let age = Math.min(DELAY, (performance.now() - since) / 1000);
  let removed = false;
  const mover: Mover = {
    step(seconds) {
      age += seconds;
      const opacity = come(age);
      if (!logo || !opacity) return true;
      const still = !motionAllowed();
      drawLogo(canvas, logo, size, age, { still, scale: window.devicePixelRatio });
      canvas.style.opacity = String(opacity);
      return !still || opacity < 1;
    },
  };
  loadMark().then(
    (loaded) => {
      if (removed) return;
      logo = loaded;
      host.append(canvas);
      move(mover);
    },
    (error) =>
      log.error('renderer', 'loading: the logo failed to load', {
        name: error instanceof Error ? error.name : typeof error,
      }),
  );
  return () => {
    removed = true;
    halt(mover);
    canvas.remove();
  };
}

/** Draws the drop into `canvas`, moving or not. Returns what stops it. */
export function animateDrop(canvas: HTMLCanvasElement, size: number, moving: boolean): () => void {
  let age = 0;
  drawDrop(canvas, size, 0, !moving);
  if (!moving) return () => {};
  const mover: Mover = {
    step(seconds) {
      age += seconds;
      drawDrop(canvas, size, age, false);
      return true;
    },
  };
  move(mover);
  return () => halt(mover);
}
