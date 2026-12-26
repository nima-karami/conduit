import { randomUUID } from 'node:crypto';

export const PART_CHARS = 256 * 1024;
/** JSON writes one character as at most six: \u0001. */
const ESCAPED = 6;

/**
 * A message's JSON in parts that join back to it. A long text is escaped one slice at a time: turning a 50 MB file
 * into JSON in one go stops the engine for half a second, and every agent's input with it. A character cut in two is
 * safe, because JSON escapes each half and the join puts them together.
 */
export function* messageParts(message: unknown, size = PART_CHARS): Generator<string> {
  const slice = Math.max(1, Math.floor(size / ESCAPED));
  const mark = randomUUID();
  const long: string[] = [];
  const frame = JSON.stringify(message, (_key, value: unknown) => {
    if (typeof value !== 'string' || value.length <= slice) return value;
    long.push(value);
    return mark;
  });

  let part = '';
  for (const [i, between] of frame.split(mark).entries()) {
    for (const piece of pieces(i === 0 ? null : long[i - 1], between, slice)) {
      if (part.length + piece.length > size) {
        yield part;
        part = '';
      }
      part += piece;
    }
  }
  yield part;
}

function* pieces(text: string | null, between: string, slice: number): Generator<string> {
  if (text !== null)
    for (let at = 0; at < text.length; at += slice)
      yield JSON.stringify(text.slice(at, at + slice)).slice(1, -1);
  for (let at = 0; at < between.length; at += slice) yield between.slice(at, at + slice);
}
