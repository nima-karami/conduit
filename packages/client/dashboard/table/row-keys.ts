import type { KeyboardEvent } from 'react';
import type { PlacedRow } from './place-rows';

/** The keys of a list of rows with one tab stop, where `at` is the row the cursor is on. */
export function rowKeys<R extends PlacedRow>(
  e: KeyboardEvent,
  rows: readonly R[],
  at: number,
  to: { move(index: number): void; open(row: R): void; menu(row: R): void },
): void {
  const row = rows[at];
  const step: Record<string, () => void> = {
    ArrowDown: () => to.move(Math.min(at + 1, rows.length - 1)),
    ArrowUp: () => to.move(at < 0 ? rows.length - 1 : Math.max(at - 1, 0)),
    Home: () => to.move(0),
    End: () => to.move(rows.length - 1),
    ArrowLeft: () => row?.parent && to.move(rows.findIndex((other) => other.key === row.parent)),
    ArrowRight: () => row && rows[at + 1]?.parent === row.key && to.move(at + 1),
    Enter: () => row && to.open(row),
    ContextMenu: () => row && to.menu(row),
    ...(e.shiftKey ? { F10: () => row && to.menu(row) } : {}),
  };
  if (e.ctrlKey || e.metaKey || e.altKey || !Object.hasOwn(step, e.key)) return;
  e.preventDefault();
  step[e.key]();
}
