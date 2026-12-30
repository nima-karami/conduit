/** The rules of a divider, without a page: see docs/plans/2026-12-29-dividers.plan.md. */

/** The way the pointer goes to make the size larger. */
export type Grows = 'left' | 'right' | 'up' | 'down';

export interface DividerBounds {
  least: number;
  most: number;
  /** Pixels in one unit of the value: 1 for a size, the shared width for a share of it. */
  unit: number;
}

const STEP_PX = 16;
const BIG_STEP_PX = 64;
const HOLD_PX = 10;
const CLOSE_PX = 80;
const LEAN_PX = 4;

export const axisOf = (grows: Grows): 'x' | 'y' =>
  grows === 'left' || grows === 'right' ? 'x' : 'y';
const signOf = (grows: Grows) => (grows === 'right' || grows === 'down' ? 1 : -1);
const within = (value: number, { least, most }: DividerBounds) =>
  Math.min(most, Math.max(least, value));

export function draggedTo({
  from,
  moved,
  grows,
  bounds,
  holdAt,
  alt,
  closes,
}: {
  from: number;
  /** Pixels the pointer has gone along the axis since the press. */
  moved: number;
  grows: Grows;
  bounds: DividerBounds;
  holdAt?: number;
  alt: boolean;
  closes: boolean;
}): { value: number; over: number; closing: boolean } {
  const raw = from + (signOf(grows) * moved) / bounds.unit;
  const value = within(raw, bounds);
  if (holdAt !== undefined && !alt && Math.abs(value - holdAt) * bounds.unit < HOLD_PX)
    return { value: within(holdAt, bounds), over: 0, closing: false };
  return {
    value,
    over: (raw - value) * bounds.unit,
    closing: closes && (bounds.least - raw) * bounds.unit > CLOSE_PX,
  };
}

const ARROWS = {
  right: ['ArrowRight', 'ArrowLeft'],
  left: ['ArrowLeft', 'ArrowRight'],
  down: ['ArrowDown', 'ArrowUp'],
  up: ['ArrowUp', 'ArrowDown'],
} as const satisfies Record<Grows, readonly [more: string, less: string]>;

/** Null for a key that is not the divider's. `past` is the limit that stopped it. */
export function keyedTo(
  key: string,
  shift: boolean,
  {
    value,
    standard,
    grows,
    bounds,
  }: { value: number; standard: number; grows: Grows; bounds: DividerBounds },
): { value: number; past: -1 | 0 | 1 } | null {
  const [more, less] = ARROWS[grows];
  const step = (shift ? BIG_STEP_PX : STEP_PX) / bounds.unit;
  const asked =
    key === more
      ? value + step
      : key === less
        ? value - step
        : key === 'Home'
          ? bounds.least
          : key === 'End'
            ? bounds.most
            : key === 'Enter'
              ? standard
              : null;
  if (asked === null) return null;
  const next = within(asked, bounds);
  const stopped = next === value && asked !== value;
  return { value: next, past: stopped ? (asked > value ? 1 : -1) : 0 };
}

/** How far the light gives when the pointer is `over` pixels past a limit. */
export const leanOf = (over: number) =>
  Math.sign(over) * LEAN_PX * (1 - Math.exp(-Math.abs(over) / 40));

export function spoken(
  value: number,
  { least, most }: DividerBounds,
  format: 'pixels' | 'percent',
) {
  const whole = (n: number) => Math.round(format === 'percent' ? n * 100 : n);
  return {
    now: whole(value),
    min: whole(least),
    max: whole(most),
    text: `${whole(value)} ${format}`,
  };
}
