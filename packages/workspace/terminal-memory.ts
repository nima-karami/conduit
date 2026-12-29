import { usefulCount } from './terminal-counts';

/** A terminal of either build of xterm. */
export interface BoundedTerminal {
  readonly cols: number;
  readonly rows: number;
  readonly parser: {
    registerCsiHandler(
      id: { final: string },
      handler: (params: (number | number[])[]) => boolean,
    ): unknown;
  };
}

/** Characters one cell keeps. Real text needs fewer, and V8 joins strings this short without a tree of parts. */
export const CELL_LENGTH = 12;

type AddToCell = (this: unknown, index: number, codePoint: number, width: number) => void;
type Repeat = (params: { params: number[] }) => boolean;

const field = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
const inside = (term: unknown, path: string[]) => path.reduce<unknown>(field, term);

/** The line classes that have the limit: all terminals of one build share theirs. */
const limited = new WeakSet<object>();

function limitCells(term: unknown): boolean {
  const lines = inside(term, ['_core', 'buffer', 'lines']);
  const get = field(lines, 'get');
  const line: unknown = typeof get === 'function' ? get.call(lines, 0) : undefined;
  const lineClass: unknown =
    typeof line === 'object' && line !== null ? Object.getPrototypeOf(line) : undefined;
  if (typeof lineClass !== 'object' || lineClass === null) return false;
  if (limited.has(lineClass)) return true;
  const add = field(lineClass, 'addCodepointToCell');
  if (typeof add !== 'function' || typeof field(lineClass, 'getString') !== 'function')
    return false;
  const addToCell = add as AddToCell;
  Reflect.set(lineClass, 'addCodepointToCell', function limitedAdd(
    this: { getString(x: number): string },
    index,
    codePoint,
    width,
  ) {
    if (this.getString(index).length < CELL_LENGTH) addToCell.call(this, index, codePoint, width);
  } as AddToCell);
  limited.add(lineClass);
  return true;
}

function limitRepeats(term: BoundedTerminal): boolean {
  const handler = inside(term, ['_core', '_inputHandler']);
  const repeat = field(handler, 'repeatPrecedingCharacter');
  const known = typeof repeat === 'function';
  term.parser.registerCsiHandler({ final: 'b' }, ([first]) => {
    const count = Number(first);
    // The list of lines knows its own limit, also that of a second screen that was higher before.
    const lines = Number(inside(term, ['_core', 'buffer', 'lines', 'maxLength'])) || term.rows;
    const useful = usefulCount('b', count, { cols: term.cols, rows: term.rows, lines });
    if (useful === count) return false;
    if (known) (repeat as Repeat).call(handler, { params: [useful] });
    return true;
  });
  return known;
}

/**
 * Call once for each new terminal, before it gets output: xterm sets no bound of its own on either. A cell keeps its
 * first characters, and a repeat gets the smallest count with the same result. `unknown`: this xterm is built
 * differently.
 */
export function boundTerminalMemory(term: BoundedTerminal): 'bounded' | 'unknown' {
  const cells = limitCells(term);
  const repeats = limitRepeats(term);
  return cells && repeats ? 'bounded' : 'unknown';
}
