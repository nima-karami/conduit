import type { SurfaceSpec } from '../motion/surfaces';
import './bar-menu.css';

export const BAR_MENU_WIDTH = 220;
/** What hangs at the right end of the app bar stands this far inside it. */
export const BAR_INSET = 12;
/** How far a curve reaches along the bar. */
const REACH = 26;

/** Where a menu hangs from the app bar, or null when its control is somewhere else. */
export function hangFromBar(
  control: Element,
  width: number = BAR_MENU_WIDTH,
): { x: number; y: number } | null {
  const bar = control.closest('.topbar')?.getBoundingClientRect();
  return bar ? { x: bar.right - BAR_INSET - width, y: bar.bottom } : null;
}

export const barMenuSurface = (
  id: string,
  control: () => Element | null,
  bar: 'app' | 'bottom' = 'app',
): SurfaceSpec => ({
  id,
  layer: 'bar',
  joined: bar,
  from: () => control()?.getBoundingClientRect() ?? null,
});

/** One side, the menu's edge at 0 and the bar ending at 0; `room` is what the bar goes on for. */
function Side({ at, room }: { at: 'start' | 'end'; room: number }) {
  // Too little bar left for the curve: the edge runs up into the bar's own rounded end.
  const g = Math.max(0, room);
  const curve = `Q0 10 ${-0.6 * g} -4Q${-g} -10 ${-g} -15`;
  const full = g >= REACH;
  const down = `M-${REACH} 0Q0 0 0 ${REACH}`;
  const up = `V${REACH}${curve}`;
  // The line goes on for a pixel, into the menu's own border.
  const line = full ? `${down}V${REACH + 1}` : `M0 ${REACH + 1}${up}`;
  const fill = full ? `${down}H1V-1H-${REACH}Z` : `M0 ${REACH}${up}L6 -1H1V${REACH}Z`;
  return (
    <svg className={`bar-outline__side bar-outline__side--${at}`}>
      <path className="bar-outline__fill" d={fill} />
      <path className="bar-outline__line" transform="translate(.5 -.5)" d={line} />
    </svg>
  );
}

/**
 * The curves that lead a bar's edge into what hangs from it, over the piece of that edge between
 * them. They are the outline the motion ends with (../motion/shapes.ts), so nothing jumps there.
 * `start` and `end` say how much of the bar is left beside each side.
 */
export function BarOutline({
  side = 'down',
  start = REACH,
  end = REACH,
}: {
  /** Down from the app bar, up from the bottom bar. */
  side?: 'down' | 'up';
  start?: number;
  end?: number;
}) {
  return (
    <span className={`bar-outline bar-outline--${side}`} aria-hidden="true">
      <span className="bar-outline__mouth" />
      <Side at="start" room={start} />
      <Side at="end" room={end} />
    </span>
  );
}
