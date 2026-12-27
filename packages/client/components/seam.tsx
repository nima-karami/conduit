import type { CSSProperties } from 'react';
import { filletOf, overlapOf } from '../motion/joint';
import type { Paint } from '../motion/shapes';
import type { JoinedPlace, Rect, Size } from '../workbench/menu-position';
import './seam.css';

/** A list that is one shape with its control, as it stands. */
export interface Joint extends JoinedPlace, Size {
  control: HTMLElement;
  host: Rect;
  /** How round the control is, and the list. */
  hostRadius: number;
  radius: number;
  paint: Paint;
}

/** Further than its shadow reaches. */
const FAR = 90;

/** The corners that a side in line with the control's runs through are square. */
export function frameStyle(joint: Joint): CSSProperties {
  const { side, host, x, width, paint, room, straight } = joint;
  const square = (isSquare: boolean) => (isSquare ? 0 : undefined);
  const start = square(Math.abs(host.left - x) < 1);
  const end = square(Math.abs(x + width - host.right) < 1);
  const vars = {
    '--popover-background': paint.fill,
    '--popover-border': paint.edge,
    '--popover-shadow': 'none',
    '--popover-room': `${room}px`,
  } as CSSProperties;
  return {
    ...vars,
    // A row that is a little longer wraps, where the list would lose its straight side.
    ...(straight && { width: host.right - host.left, minWidth: 0 }),
    ...(side === 'below'
      ? { borderTopLeftRadius: start, borderTopRightRadius: end }
      : { borderBottomLeftRadius: start, borderBottomRightRadius: end }),
  };
}

/** What the control wears: its corners at the list are square. */
export const controlRadius = ({ side, hostRadius: r }: Joint) =>
  side === 'below' ? `${r}px ${r}px 0 0` : `0 0 ${r}px ${r}px`;

function Curve({ at, x, reach }: { at: 'start' | 'end'; x: number; reach: number }) {
  if (reach <= 0) return null;
  // The line goes on for a pixel, into the control's edge and the list's.
  const line = `M${-reach - 0.5} 0H${-reach}Q0 0 0 ${-reach}V${-reach - 0.5}`;
  const fill = `M${-reach} 1V0Q0 0 0 ${-reach}H1V1Z`;
  return (
    <svg className={`seam__curve seam__curve--${at}`} style={{ left: at === 'start' ? x : x - 1 }}>
      <path className="seam__fill" d={fill} />
      <path className="seam__line" transform="translate(.5 .5)" d={line} />
    </svg>
  );
}

/**
 * The outline and the shadow that a list has together with its control. It is what the motion ends
 * with (../motion/pour.ts), so nothing jumps there. Drawn for a list below; above it is mirrored.
 */
export function Seam({ joint }: { joint: Joint }) {
  const { side, host, x, width, height, straight, radius, hostRadius: round } = joint;
  const start = host.left - x;
  const breadth = host.right - host.left;
  const end = x + width - host.right;
  const depth = host.bottom - host.top;
  const into = straight ? overlapOf(depth, radius, round) : 0;
  const reach = filletOf(depth, round);
  const [l, r] = [start, start + breadth];
  const above = side === 'above';
  // The control is not in the shadow of its own list.
  const [top, bottom] = above ? [height, height + depth] : [into - depth, into];
  const around = `M${-FAR} ${-FAR}H${width + FAR}V${height + into + FAR}H${-FAR}Z`;
  return (
    <span className="seam" aria-hidden="true">
      <span
        className="seam__shade"
        style={{
          inset: above ? `0 0 ${-into}px` : `${-into}px 0 0`,
          borderRadius: radius,
          clipPath: `path(evenodd, "${around}M${l} ${top}H${r}V${bottom}H${l}Z")`,
        }}
      />
      <span className={`seam__edge seam__edge--${side}`}>
        <span
          className="seam__neck"
          style={{
            left: l,
            width: breadth,
            height: depth,
            borderRadius: `${round}px ${round}px 0 0`,
          }}
        />
        <span className="seam__mouth" style={{ left: l + 1, width: breadth - 2 }} />
        {start >= 1 && <Curve at="start" x={l} reach={reach} />}
        {end >= 1 && <Curve at="end" x={r} reach={reach} />}
      </span>
    </span>
  );
}
