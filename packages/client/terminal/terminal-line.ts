import type { RowView } from '@conduit/workspace/input-box-rows';
import type { Terminal } from '@xterm/xterm';
import type { Line } from './typing-prediction';

type Screen = Pick<Terminal, 'buffer' | 'cols'>;

/** Buffer rows as the input box rules read them. Memoised, so make a new one for each question. */
export function rowViews(term: Screen): (y: number) => RowView | undefined {
  const buf = term.buffer.active;
  const cell = buf.getNullCell();
  const bgOf = () => (cell.isBgDefault() ? '' : `${cell.getBgColorMode()}:${cell.getBgColor()}`);
  // Text is read lazily: the keyboard path asks for every viewport row, and the echo walks mostly
  // stop on a style check.
  const views = new Map<number, RowView | undefined>();
  return (y) => {
    if (views.has(y)) return views.get(y);
    const line = buf.getLine(y);
    let view: RowView | undefined;
    if (line) {
      line.getCell(term.cols - 1, cell);
      const bgLast = bgOf();
      line.getCell(0, cell);
      let text: string | undefined;
      view = {
        get text() {
          text ??= line.translateToString(true);
          return text;
        },
        bg0: bgOf(),
        dim0: cell.isDim() !== 0,
        bgLast,
      };
    }
    views.set(y, view);
    return view;
  };
}

export function cursorLine(term: Screen): Omit<Line, 'agentBox'> | null {
  const buf = term.buffer.active;
  const row = buf.baseY + buf.cursorY;
  const line = buf.getLine(row);
  if (!line) return null;
  const cell = buf.getNullCell();
  const cells: string[] = [];
  let dim = false;
  let plain = false;
  for (let x = 0; x < term.cols; x++) {
    line.getCell(x, cell);
    // The second half of a wide letter has no letter of its own and is not a space.
    const chars = cell.getWidth() === 0 ? '' : cell.getChars() || ' ';
    cells.push(chars);
    if (x < buf.cursorX || chars === ' ') continue;
    if (cell.isDim()) dim = true;
    else plain = true;
  }
  return { row, cells, col: buf.cursorX, hint: dim && !plain };
}

export function lineCells(term: Screen, row: number): string[] | null {
  const line = term.buffer.active.getLine(row);
  if (!line) return null;
  const cell = term.buffer.active.getNullCell();
  return Array.from({ length: term.cols }, (_, x) => {
    line.getCell(x, cell);
    return cell.getWidth() === 0 ? '' : cell.getChars() || ' ';
  });
}
