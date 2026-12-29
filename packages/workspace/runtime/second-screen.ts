/** A terminal of either build of xterm. */
export interface ResizableTerminal {
  readonly rows: number;
  readonly buffer: { readonly normal: ScreenLines; readonly alternate: ScreenLines };
}
interface ScreenLines {
  readonly length: number;
  readonly baseY: number;
}
interface LineList {
  readonly length: number;
  maxLength: number;
}

const field = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;

const isLineList = (value: unknown): value is LineList =>
  Number.isInteger(field(value, 'length')) && Number.isInteger(field(value, 'maxLength'));

function secondScreenLines(term: unknown): LineList | null {
  const lines = ['_core', 'buffers', 'alt', 'lines'].reduce<unknown>(field, term);
  return isLineList(lines) ? lines : null;
}

/**
 * Call right after each resize. xterm 6 doesn't resize the second screen, that of an editor, while no program uses it,
 * and its line list keeps the old limit. In a terminal that was higher before, the editor's screen then scrolls into a
 * history it must not have, and a later resize leaves it with fewer lines than rows. The next write to one of them
 * throws. `unknown`: this xterm is built differently, and nothing was done.
 */
export function keepSecondScreenInSize(
  term: ResizableTerminal,
): 'corrected' | 'not-needed' | 'unknown' {
  const lines = secondScreenLines(term);
  if (!lines) return 'unknown';
  if (lines.length > 0 || lines.maxLength === term.rows) return 'not-needed';
  lines.maxLength = term.rows;
  return 'corrected';
}

/** Whether a screen has fewer lines than rows. The second one is empty until a program uses it. */
export function lacksLines({ rows, buffer: { normal, alternate } }: ResizableTerminal): boolean {
  const used = alternate.length > 0 ? [normal, alternate] : [normal];
  return used.some(({ length, baseY }) => length < baseY + rows);
}
