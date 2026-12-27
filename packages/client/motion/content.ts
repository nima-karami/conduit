import type { Box, Outline } from './piece';

const EDGE = 130;
/** Behind an edge that runs, over which what it uncovers is still faint. */
const FAINT = 150;
const ease = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);

/**
 * How a panel's content comes: uncovered from the top, simply faded in, or uncovered by the panel's
 * own edge as that runs in the direction of `toward`.
 */
export interface Entrance {
  how: 'wipe' | 'fade' | 'follow';
  toward?: 'left' | 'top' | 'right' | 'bottom';
  wait: number;
  time: number;
  /** Not before this is true. */
  once?: () => boolean;
}

const inside = (a: Box, b: Box) =>
  b[0] <= a[0] + 0.5 && b[1] <= a[1] + 0.5 && b[2] >= a[2] - 0.5 && b[3] >= a[3] - 0.5;
/** Leaves of an element standing at `own` only what lies in `window`. */
function cover(style: CSSStyleDeclaration, own: Box, window: Box, image: string | null) {
  if (!image && inside(own, window)) {
    style.maskImage = '';
    return;
  }
  const [left, top, right, bottom] = window;
  style.maskImage = image ?? 'linear-gradient(#000, #000)';
  style.maskRepeat = 'no-repeat';
  style.maskPosition = `${(left - own[0]).toFixed(1)}px ${(top - own[1]).toFixed(1)}px`;
  style.maskSize = `${Math.max(0, right - left).toFixed(1)}px ${Math.max(0, bottom - top).toFixed(1)}px`;
}
const COVERS = ['translate', 'opacity', 'mask-image', 'mask-repeat', 'mask-position', 'mask-size'];

/**
 * What stands on a panel. New content is at its final place from the first frame and is only covered:
 * by the panel's edges, and until it has been uncovered. A mask does that without moving anything,
 * and, unlike a clip, it leaves every control under the pointer where it will be. Content that stays
 * while its panel goes elsewhere rides along instead, or it would part from the shape around it.
 */
export class Content {
  private shown = 1;
  private entrance: Entrance | null = null;

  constructor(
    readonly element: HTMLElement,
    /** Only a panel's own element ends at the panel's edges. */
    private readonly clipped: boolean,
  ) {
    element.dataset.moving = '';
  }
  enter(entrance: Entrance) {
    this.entrance = { ...entrance };
    this.shown = 0;
  }
  get entering() {
    return this.entrance !== null;
  }
  step(seconds: number) {
    const { entrance } = this;
    if (!entrance) return;
    if (entrance.once && !entrance.once()) return;
    entrance.once = undefined;
    entrance.wait -= seconds;
    if (entrance.wait > 0) return;
    this.shown = Math.min(1, this.shown + seconds / entrance.time);
    if (this.shown === 1) this.entrance = null;
  }
  /** Back where the page has it, to be measured. */
  settle() {
    this.element.style.translate = '';
  }
  /**
   * `laid` is the element's place and `panel` what it stands on. What stays while its panel goes
   * elsewhere is still `away` from its place, or that far `down`, and is not seen past `end`.
   */
  paint(laid: Box, { window: piece, target }: Outline, away = 0, end = laid[2], down = 0) {
    const { style } = this.element;
    const x = Math.abs(away) > 0.2 ? away : 0;
    const y = Math.abs(down) > 0.2 ? down : 0;
    style.translate = x || y ? `${x.toFixed(1)}px ${y.toFixed(1)}px` : '';
    const own: Box = [laid[0] + x, laid[1] + y, laid[2] + x, laid[3] + y];
    const { how, toward = 'bottom' } = this.entrance ?? {};
    const wiped = how === 'wipe';
    const isFaded = how === 'fade' || (wiped && this.shown === 0);
    style.opacity = isFaded ? this.shown.toFixed(3) : '';
    // The end of a strip would reach into the next panel.
    const window: Box = this.clipped ? piece : [own[0], own[1], Math.min(own[2], end), own[3]];
    if (how === 'follow') {
      const faint = ((1 - ease(this.shown)) * FAINT).toFixed(1);
      cover(
        style,
        own,
        window,
        `linear-gradient(to ${toward}, #000 calc(100% - ${faint}px), transparent)`,
      );
      return;
    }
    const height = this.clipped ? target[3] - target[1] : own[3] - own[1];
    const edge = ease(this.shown) * (height + EDGE);
    const image = `linear-gradient(#000 ${(edge - EDGE).toFixed(1)}px, transparent ${edge.toFixed(1)}px)`;
    cover(style, own, window, wiped ? image : null);
  }
  release() {
    const { style, dataset } = this.element;
    for (const name of COVERS) style.removeProperty(name);
    delete dataset.moving;
  }
}

const FADE_S = 0.08;
/** More than this is not worth the time it takes to copy. */
const MOST_NODES = 1500;
const LIVE = 'iframe,webview,video,audio,canvas,script,object,embed';

/** A copy that looks as the element does, at a place of its own over the page, and out of reach. */
export function standIn(
  element: HTMLElement,
  [left, top, right, bottom]: Box,
  scrolls: Scrolls,
  z?: number,
): { copy: HTMLElement; remove(): void } | null {
  const nodes = element.querySelectorAll('*');
  if (nodes.length > MOST_NODES) return null;
  const copy = element.cloneNode(true) as HTMLElement;
  const copies = copy.querySelectorAll('*');
  const moved = [...nodes].flatMap((node, i) => {
    const at = scrolls.get(node);
    return at ? [{ node: copies[i], at }] : [];
  });
  for (const node of [copy, ...copies]) {
    node.removeAttribute('id');
    // Radio buttons and details of one name know each other across the whole page.
    node.removeAttribute('name');
  }
  for (const live of copy.querySelectorAll(LIVE)) live.remove();
  copy.removeAttribute('hidden');
  copy.style.cssText += `;position:fixed;left:${left}px;top:${top}px;width:${right - left}px;height:${bottom - top}px;margin:0;box-sizing:border-box;pointer-events:none;animation:none`;
  // The backdrop that held it above the page does not come along.
  if (z !== undefined) copy.style.zIndex = String(z);
  // Its look depends on what it stood in, so that comes along without a box of its own.
  let outer = copy;
  for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) {
    const shell = at.cloneNode(false) as HTMLElement;
    shell.removeAttribute('id');
    shell.removeAttribute('hidden');
    shell.style.display = 'contents';
    shell.append(outer);
    outer = shell;
  }
  outer.inert = true;
  outer.setAttribute('aria-hidden', 'true');
  outer.dataset.farewell = '';
  document.body.append(outer);
  for (const { node, at } of moved) node.scrollTop = at;
  return { copy, remove: () => outer.remove() };
}

/** What was on a panel that has gone, for the moment it takes to fade. */
export class Farewell {
  private left = 1;

  private constructor(
    readonly element: HTMLElement,
    private readonly own: Box,
    /** The panel it was on, which it never reaches out of while that shrinks. */
    private readonly panel: Pick<Outline, 'window'> | undefined,
    private readonly end: () => void,
  ) {}

  /** The element itself, where the page only makes it invisible: a terminal cannot be copied. */
  static of(element: HTMLElement, own: Box, panel?: Pick<Outline, 'window'>): Farewell {
    element.dataset.moving = '';
    element.style.visibility = 'visible';
    return new Farewell(element, own, panel, () => {
      for (const name of ['visibility', ...COVERS]) element.style.removeProperty(name);
      delete element.dataset.moving;
    });
  }

  /** A copy of an element that the page is taking away. */
  static copy(
    element: HTMLElement,
    own: Box,
    scrolls: Scrolls,
    z?: number,
    panel?: Pick<Outline, 'window'>,
  ): Farewell | null {
    const stand = standIn(element, own, scrolls, z);
    if (!stand) return null;
    stand.copy.dataset.moving = '';
    return new Farewell(stand.copy, own, panel, stand.remove);
  }

  /** False once it is over. */
  step(seconds: number): boolean {
    this.left -= seconds / FADE_S;
    if (this.left <= 0) {
      this.end();
      return false;
    }
    this.element.style.opacity = this.left.toFixed(3);
    if (this.panel) cover(this.element.style, this.own, this.panel.window, null);
    return true;
  }
  stop() {
    this.end();
  }
  is(element: HTMLElement) {
    return element === this.element;
  }
}

/** How far things are scrolled: a hidden element no longer knows. */
export type Scrolls = WeakMap<Element, number>;
