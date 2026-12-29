import type { ReactNode } from 'react';
import './count-badge.css';

const MOST = 99;

/** A number on an icon's corner. Hidden from assistive tech: the control's name says it, in full. */
export function Counted({
  count,
  urgent = false,
  mark,
  children,
}: {
  count: number;
  urgent?: boolean;
  /** Ahead of the number, so that colour is not the only sign of what kind it is. */
  mark?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className="counted">
      {children}
      {count > 0 && (
        <span
          className={`topbar__badge${urgent ? ' topbar__badge--urgent' : ''}`}
          aria-hidden="true"
        >
          {mark}
          {count > MOST ? `${MOST}+` : count}
        </span>
      )}
    </span>
  );
}
