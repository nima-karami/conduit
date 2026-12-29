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
  readonly buffer: { readonly active: ReadableBuffer };
}
interface ReadableBuffer {
  readonly baseY: number;
  readonly cursorX: number;
  readonly cursorY: number;
  getLine(y: number): { getCell(x: number): { getChars(): string } | undefined } | undefined;
}

/** UTF-16 units one cell keeps. The longest text people write in one, a flag made of tags, has 14. */
export const CELL_LENGTH = 32;
/** V8 joins strings up to this length into one; a longer one keeps all its parts, at 20 times the memory. */
const FLAT_LENGTH = 12;
/** Up to this, a letter with its mark or an emoji, a repeat may also fill the history. */
const PLAIN_CELL = 2;
/** Places in the text that links keep, as many as the window has lines of history. */
export const LINK_PLACES = 10_000;
/**
 * Characters a title or another text inside a sequence can have. Nothing here reads a longer one: whoever adds images
 * or the clipboard, which come this way, has to give them a bound of their own.
 */
export const PAYLOAD_LENGTH = 65_536;

type Method = (this: unknown, ...args: never[]) => unknown;

const field = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
const inside = (from: unknown, ...path: string[]) => path.reduce<unknown>(field, from);
const classOf = (value: unknown): object | null =>
  typeof value === 'object' && value !== null ? Object.getPrototypeOf(value) : null;

/** What has its limit already: all terminals of one build share their classes. */
const limited = new WeakSet<object>();

function limit(owner: unknown, name: string, change: (original: Method) => Method): boolean {
  const original = field(owner, name);
  if (typeof owner !== 'object' || owner === null || typeof original !== 'function') return false;
  if (limited.has(owner)) return true;
  limited.add(owner);
  return Reflect.set(owner, name, change(original as Method));
}

interface Line {
  getString(x: number): string;
  _combined: Record<number, string>;
}

function limitCells(term: unknown): boolean {
  const lines = inside(term, '_core', 'buffer', 'lines');
  const get = field(lines, 'get');
  const line: unknown = typeof get === 'function' ? get.call(lines, 0) : undefined;
  if (typeof field(line, 'getString') !== 'function' || !field(line, '_combined')) return false;
  return limit(classOf(line), 'addCodepointToCell', (add) => {
    return function (this: unknown, x: number, codePoint: number, width: number) {
      const cells = this as Line;
      const before = cells.getString(x);
      const added = String.fromCodePoint(codePoint);
      // A whole character or none: half a surrogate pair is no text.
      if (before.length + added.length > CELL_LENGTH) return;
      add.call(this, x as never, codePoint as never, width as never);
      if (before.length + added.length > FLAT_LENGTH) cells._combined[x] = [before, added].join('');
    } as Method;
  });
}

interface LinkEntry {
  lines: { readonly line: number; dispose(): void }[];
}

/** The oldest links go first. Their text stays and only can't be clicked any more. */
function limitLinks(term: unknown): boolean {
  const links = inside(term, '_core', '_oscLinkService');
  const entries = field(links, '_dataByLinkId');
  const withId = field(links, '_entriesWithId');
  const buffers = inside(term, '_core', 'buffers');
  const markers = () =>
    ['normal', 'alt'].map((name) => Number(inside(buffers, name, 'markers', 'length')));
  if (!(entries instanceof Map) || !(withId instanceof Map)) return false;
  if (markers().some(Number.isNaN)) return false;
  const kept = entries as Map<number, LinkEntry>;
  const dropOldest = () => {
    while (markers().some((count) => count > LINK_PLACES)) {
      const [oldest] = kept;
      if (!oldest) return;
      for (const place of [...oldest[1].lines]) place.dispose();
      kept.delete(oldest[0]);
    }
  };
  // A new place is always added through this one, or with a new link.
  const after = (original: Method): Method =>
    function (this: unknown, ...args) {
      const result = original.apply(this, args);
      dropOldest();
      return result;
    };
  const addLine = field(links, 'addLineToLink');
  if (typeof addLine !== 'function') return false;
  const addPlace = after(addLine as Method);
  Reflect.set(links as object, 'addLineToLink', function (this: unknown, id: number, y: number) {
    // xterm asks for each character and looks through all lines of the link, where the newest is the last.
    if (kept.get(id)?.lines.at(-1)?.line !== y) addPlace.call(this, id as never, y as never);
  });
  // A reset takes new screens and forgets the places on the old ones, but each link would keep its old screen.
  const resets = limit(buffers, 'reset', (reset) => {
    return function (this: unknown, ...args) {
      kept.clear();
      withId.clear();
      return reset.apply(this, args);
    };
  });
  return resets && limit(links, 'registerLink', after);
}

interface Payload {
  _data: string;
  _hitLimit: boolean;
}

function limitPayloads(term: unknown): boolean {
  const parser = inside(term, '_core', '_inputHandler', '_parser');
  return ['_oscParser', '_dcsParser'].every((name) => {
    const handlers = field(inside(parser, name), '_handlers');
    const first = Object.values(handlers ?? {}).flat()[0];
    if (typeof field(first, '_data') !== 'string' || typeof field(first, '_hitLimit') !== 'boolean')
      return false;
    return limit(classOf(first), 'put', (put) => {
      return function (this: unknown, ...args) {
        put.apply(this, args);
        const payload = this as Payload;
        // Over its own, much higher limit xterm drops the whole text too.
        if (payload._data.length <= PAYLOAD_LENGTH) return;
        payload._data = '';
        payload._hitLimit = true;
      };
    });
  });
}

function limitRepeats(term: BoundedTerminal): boolean {
  const handler = inside(term, '_core', '_inputHandler');
  const repeat = field(handler, 'repeatPrecedingCharacter');
  const known = typeof repeat === 'function';
  term.parser.registerCsiHandler({ final: 'b' }, ([first]) => {
    const count = Number(first);
    const { cols, rows } = term;
    // The list of lines knows its own limit, also that of a second screen that was higher before.
    const lines = Number(inside(term, '_core', 'buffer', 'lines', 'maxLength')) || rows;
    let useful = usefulCount('b', count, { cols, rows, lines });
    if (useful > cols * rows && longestBefore(term.buffer.active) > PLAIN_CELL)
      useful = cols * rows;
    if (useful === count) return false;
    if (known) repeat.call(handler, { params: [useful] });
    return true;
  });
  return known;
}

/** xterm repeats one of these cells; which one depends on a width it keeps to itself. */
function longestBefore(buffer: ReadableBuffer): number {
  const line = buffer.getLine(buffer.baseY + buffer.cursorY);
  return Math.max(
    ...[-2, -1, 0].map((at) => line?.getCell(buffer.cursorX + at)?.getChars().length ?? 0),
  );
}

/**
 * Call once for each new terminal, before it gets output: xterm sets no bound of its own on what these keep, or a very
 * high one. `unknown`: this xterm is built differently.
 */
export function boundTerminalMemory(term: BoundedTerminal): 'bounded' | 'unknown' {
  const all = [limitCells(term), limitLinks(term), limitPayloads(term), limitRepeats(term)];
  return all.every(Boolean) ? 'bounded' : 'unknown';
}
