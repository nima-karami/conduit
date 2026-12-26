import { type RefObject, useCallback, useLayoutEffect, useRef } from 'react';
import { motionAllowed } from './allowed';
import { POINTS } from './body';
import { clamp, flow, water } from './drop';
import { inSteps, play } from './frames';
import type { Box } from './piece';
import { Spring } from './piece';
import { copyRow, seenPart } from './row-copy';

// A group that opens or closes: its lower edge runs, the pressed place ahead, and uncovers what is
// in it, while what is below rides along. The numbers are those of the approved mock.

/** Longer than a press takes to change the page. */
const FRESH_MS = 700;
/** Of a long list only the rows that can be seen take part, and of those no more than these. */
const MOST = 40;
/** So much nearer than at rest two rows may come. */
const SQUEEZE = 6;
const STILL = 1;
/** A tree opens its rows with the arrow keys. */
const OPENING = new Set(['Enter', ' ', 'ArrowLeft', 'ArrowRight']);

export interface Group {
  /** What stands below one another and rides: the groups, or the rows of a flat list. */
  blocks: string;
  /** What is uncovered, within a group or after its row. */
  lines: string;
  /** What turns by a quarter in the head of a group. */
  chevron?: string;
  /**
   * Which lines are the pressed block's own. For a windowed list, which draws and drops others
   * while a group moves.
   */
  owns?(pressed: HTMLElement, line: HTMLElement, stoodIn: readonly HTMLElement[]): boolean;
  /** The groups are cards with an outline all around: nothing leans, what is below only rides. */
  outlined?: boolean;
}

interface Before {
  at: number;
  x: number | null;
  pressed: HTMLElement | null;
  blocks: Map<HTMLElement, DOMRect>;
  /** With what each line stood in, up to the list. */
  lines: Map<HTMLElement, { rect: DOMRect; shells: HTMLElement[] }>;
}

interface Line {
  element: HTMLElement;
  rect: DOMRect;
  isCopy: boolean;
}

const isThere = ({ height }: DOMRect) => height > 0;

function shellsOf(line: HTMLElement, list: HTMLElement): HTMLElement[] {
  const shells: HTMLElement[] = [];
  for (let at = line.parentElement; at && at !== list; at = at.parentElement) shells.push(at);
  return shells;
}

function look(list: HTMLElement, { blocks, lines }: Group) {
  const all = (selector: string) => [...list.querySelectorAll<HTMLElement>(selector)];
  const placed = (elements: HTMLElement[]) =>
    elements
      .filter((element) => !element.closest('[data-leaving]'))
      .map((element) => [element, element.getBoundingClientRect()] as const)
      .filter(([, rect]) => isThere(rect));
  return { blocks: new Map(placed(all(blocks))), lines: new Map(placed(all(lines))) };
}

/** A picture of a line that is gone, where it stood, looking as it did in its group. */
function leave(list: HTMLElement, line: HTMLElement, rect: DOMRect, shells: HTMLElement[]) {
  const outer = list.getBoundingClientRect();
  const place = {
    top: rect.top - outer.top - list.clientTop + list.scrollTop,
    left: rect.left - outer.left - list.clientLeft + list.scrollLeft,
    width: rect.width,
    height: rect.height,
  };
  const copy = copyRow(line, place);
  copy.style.boxSizing = 'border-box';
  let top = copy;
  for (const each of shells) {
    const shell = each.cloneNode(false) as HTMLElement;
    shell.removeAttribute('id');
    shell.removeAttribute('hidden');
    shell.setAttribute('aria-hidden', 'true');
    shell.style.display = 'contents';
    shell.append(top);
    top = shell;
  }
  top.dataset.leaving = '';
  list.append(top);
  return { copy, remove: () => top.remove() };
}

/** The part of `rect` over the running edge. */
function above(rect: DOMRect, edge: Float64Array, [left, , right]: Box): string {
  const points = Array.from(edge, (y, i) => {
    const x = left + ((right - left) * i) / (POINTS - 1) - rect.left;
    return `${x.toFixed(1)}px ${(y - rect.top).toFixed(1)}px`;
  });
  return `polygon(${(right - rect.left).toFixed(1)}px -9px, ${(left - rect.left).toFixed(1)}px -9px, ${points.join(', ')})`;
}

interface Running {
  group: HTMLElement | null;
  /** Where its edge is now. */
  edge(): number;
  stop(): void;
}

function unfold(
  list: HTMLElement,
  before: Before,
  group: Group,
  from: number | null,
): Running | null {
  const { pressed, x } = before;
  const now = look(list, group);
  const view = seenPart(list);
  const isSeen = ({ top, bottom }: DOMRect) => bottom > view.top && top < view.bottom;

  const { owns, outlined } = group;
  const come = [...now.lines].filter(
    ([line]) =>
      !before.lines.has(line) &&
      (!owns || (!!pressed && owns(pressed, line, shellsOf(line, list)))),
  );
  const gone = [...before.lines].filter(
    ([line, { shells }]) =>
      !now.lines.has(line) && (!owns || (!!pressed && owns(pressed, line, shells))),
  );
  if (!come.length && !gone.length) return null;
  const isOpening = come.length > 0;
  const rects = isOpening ? come.map(([, rect]) => rect) : gone.map(([, { rect }]) => rect);
  const [was, is] = [pressed && before.blocks.get(pressed), pressed && now.blocks.get(pressed)];
  const top = Math.min(...rects.map((rect) => rect.top));
  const end = Math.max(...rects.map((rect) => rect.bottom));
  // The group's own lower edge where it has one, else that of the lines.
  const isWhole = was && is && Math.abs(was.height - is.height) > 1;
  const [first, last] = isWhole ? [was.bottom, is.bottom] : isOpening ? [top, end] : [end, top];
  const left = Math.min(...rects.map((rect) => rect.left), is?.left ?? Number.POSITIVE_INFINITY);
  const right = Math.max(...rects.map((rect) => rect.right), is?.right ?? 0);
  const start = clamp(from ?? first, view.top, view.bottom);
  const body = water([left, Math.min(start, last) - 1, right, start], 0);
  const goal = clamp(last, view.top, view.bottom);
  const at = clamp(((x ?? left + 60) - left) / Math.max(1, right - left), 0.06, 0.94);
  flow(body, [left, body.box[1], right, goal], {
    radius: 0,
    corner: [150, 21],
    lead: 3,
    at,
    pace: isOpening ? 0.95 : 1.2,
  });

  const isStatic = getComputedStyle(list).position === 'static';
  if (isStatic) list.style.position = 'relative';
  const removals: (() => void)[] = [];
  const lines: Line[] = outlined
    ? []
    : isOpening
      ? come
          .filter(([, rect]) => isSeen(rect))
          .slice(0, MOST)
          .map(([element, rect]) => ({ element, rect, isCopy: false }))
      : gone
          .filter(([, { rect }]) => isSeen(rect))
          .slice(0, MOST)
          .map(([element, { rect, shells }]) => {
            const { copy, remove } = leave(list, element, rect, shells);
            removals.push(remove);
            return { element: copy, rect, isCopy: true };
          });

  let order = 0;
  const uncovered = new Set(come.map(([line]) => line));
  const riders = [...now.blocks]
    .flatMap(([element, rect]) => {
      const old = before.blocks.get(element);
      if (element === pressed || (!isSeen(rect) && !(old && isSeen(old)))) return [];
      // One that was not drawn before stays behind those that ride, and never over them.
      if (!old)
        return !uncovered.has(element) && is && rect.top > is.top
          ? [{ element, by: 0, top: rect.top }]
          : [];
      const by = old.top - rect.top;
      return Math.abs(by) < 1 ? [] : [{ element, by, top: rect.top }];
    })
    .sort((a, b) => a.top - b.top)
    .slice(0, MOST)
    .map(({ element, by }) => {
      const y = new Spring(by, 185, 19);
      y.target = 0;
      return { element, y, wait: 0.03 * Math.min(++order, 10) + 0.16 * (0.5 - at) ** 2 };
    });

  const chevron = group.chevron ? pressed?.querySelector<SVGElement>(group.chevron) : null;
  const turn = new Spring(isOpening ? -90 : 90, 260, 17);
  turn.target = 0;
  if (chevron) chevron.style.transition = 'none';
  // The line under a group is its lower edge, and runs with it.
  const rule = isWhole && pressed && !outlined ? ruleOf(list, pressed) : null;

  const paint = () => {
    const edge = body.at[3];
    const height = body.box[3];
    for (const { element, rect } of lines) {
      const half = rect.height / 2;
      element.style.opacity = clamp((height - rect.top - half) / Math.min(16, half), 0, 1).toFixed(
        3,
      );
      element.style.clipPath = height - rect.bottom > 24 ? '' : above(rect, edge, body.box);
    }
    // Pushed by the edge, and by one another: rows that lag never slide over what comes before them.
    let least = Math.max(...edge) - goal;
    for (const { element, y } of riders) {
      least = Math.max(y.value, least);
      element.style.translate = `0 ${least.toFixed(1)}px`;
      least -= SQUEEZE;
    }
    if (chevron) chevron.style.rotate = `${turn.value.toFixed(1)}deg`;
    rule?.paint(edge, body.box);
  };
  paint();
  const stop = play(
    (seconds) => {
      for (const rider of riders) rider.wait -= seconds;
      inSteps(seconds, (part) => {
        body.step(part);
        turn.step(part);
        for (const { y, wait } of riders) if (wait <= 0) y.step(part);
      });
      paint();
      return !body.calm || turn.unrest > STILL || riders.some(({ y }) => y.unrest > STILL);
    },
    () => {
      for (const remove of removals) remove();
      for (const { element, isCopy } of lines) {
        if (isCopy) continue;
        element.style.removeProperty('opacity');
        element.style.removeProperty('clip-path');
      }
      for (const { element } of riders) element.style.removeProperty('translate');
      if (chevron) {
        chevron.style.removeProperty('rotate');
        chevron.style.removeProperty('transition');
      }
      rule?.remove();
      if (isStatic) list.style.removeProperty('position');
    },
  );
  return { group: pressed, edge: () => body.box[3], stop };
}

const SVG = 'http://www.w3.org/2000/svg';

function ruleOf(list: HTMLElement, group: HTMLElement) {
  const { borderBottomWidth, borderBottomColor } = getComputedStyle(group);
  const width = Number.parseFloat(borderBottomWidth) || 0;
  if (!width) return null;
  const picture = document.createElementNS(SVG, 'svg');
  const line = document.createElementNS(SVG, 'path');
  picture.setAttribute('aria-hidden', 'true');
  picture.dataset.leaving = '';
  picture.style.cssText =
    'position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none';
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', borderBottomColor);
  line.setAttribute('stroke-width', String(width));
  picture.append(line);
  list.append(picture);
  group.style.borderBottomColor = 'transparent';
  const outer = list.getBoundingClientRect();
  const [x, y] = [
    outer.left + list.clientLeft - list.scrollLeft,
    outer.top + list.clientTop - list.scrollTop,
  ];
  return {
    paint(edge: Float64Array, [left, , right]: Box) {
      const points = Array.from(
        edge,
        (at, i) =>
          `${(left - x + ((right - left) * i) / (POINTS - 1)).toFixed(1)} ${(at - y - width / 2).toFixed(2)}`,
      );
      line.setAttribute('d', `M${points.join('L')}`);
    },
    remove() {
      picture.remove();
      group.style.removeProperty('border-bottom-color');
    },
  };
}

/**
 * Opens and closes the groups of a list. `open` changes with what is open; the page shows or hides
 * the lines itself, at once. Only what a person has just pressed in the list moves. Nothing is
 * measured until then. The function it returns tells an effect declared after it whether this
 * commit moved a group.
 */
export function useUnfolding(
  list: RefObject<HTMLElement | null>,
  open: string,
  { blocks, lines, chevron = '', owns, outlined }: Group,
): () => boolean {
  const took = useRef(false);
  const before = useRef<Before | null>(null);
  const running = useRef<Running | null>(null);
  const last = useRef(open);

  // Each commit: a list may come into the page long after the component that holds it.
  useLayoutEffect(() => {
    const within = list.current;
    if (!within) return;
    const onPress = (event: Event) => {
      if (event instanceof KeyboardEvent && !OPENING.has(event.key)) return;
      if (!motionAllowed() || !(event.target instanceof Element)) return;
      const now = look(within, { blocks, lines });
      const isPointed = event instanceof MouseEvent && event.detail > 0;
      before.current = {
        at: performance.now(),
        x: isPointed ? event.clientX : null,
        pressed: event.target.closest<HTMLElement>(blocks),
        blocks: now.blocks,
        lines: new Map(
          [...now.lines].map(([line, rect]) => [line, { rect, shells: shellsOf(line, within) }]),
        ),
      };
    };
    within.addEventListener('click', onPress, true);
    within.addEventListener('keydown', onPress, true);
    return () => {
      within.removeEventListener('click', onPress, true);
      within.removeEventListener('keydown', onPress, true);
    };
  });

  useLayoutEffect(() => {
    took.current = false;
    if (last.current === open) return;
    last.current = open;
    const was = before.current;
    before.current = null;
    const known = running.current;
    const from = known && known.group === was?.pressed ? known.edge() : null;
    known?.stop();
    running.current = null;
    if (!list.current || !was || performance.now() - was.at > FRESH_MS || !motionAllowed()) return;
    const group = { blocks, lines, chevron, ...(owns && { owns }), outlined: !!outlined };
    running.current = unfold(list.current, was, group, from);
    took.current = running.current !== null;
  });
  useLayoutEffect(() => () => running.current?.stop(), []);
  return useCallback(() => took.current, []);
}
