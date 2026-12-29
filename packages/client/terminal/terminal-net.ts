import { keepSecondScreenInSize, lacksLines } from '@conduit/workspace/second-screen';
import type { Terminal } from '@xterm/xterm';
import { log } from '../log';

interface WriteQueue {
  _innerWrite(...args: unknown[]): void;
}

function writeQueue(term: unknown): WriteQueue | null {
  const queue = (term as { _core?: { _writeBuffer?: Partial<WriteQueue> } })._core?._writeBuffer;
  return typeof queue?._innerWrite === 'function' ? (queue as WriteQueue) : null;
}

let told = false;
function tellUnknown() {
  if (told) return;
  told = true;
  log.warn('renderer', 'xterm is built differently, so its faults are not caught');
}

/** Where it was thrown, which says nothing of what the terminal shows. */
const placeOf = (error: unknown) =>
  error instanceof Error
    ? (/\n\s*at (?:new )?([\w$.<>]+) \(/.exec(error.stack ?? '')?.[1] ?? '')
    : '';

/**
 * An error while xterm draws in what was written stops its queue for good, and a screen that lacks lines throws at one
 * of the next writes. Both tell `onBroken`, once, and nothing is written from then on. Call before the first write.
 */
export function catchBroken(term: Terminal, onBroken: () => void): void {
  let broken = false;
  const breakDown = (reason: string, error?: unknown) => {
    if (broken) return;
    broken = true;
    const name = error instanceof Error ? error.name : undefined;
    log.warn('renderer', 'terminal broke, made anew', { reason, name, at: placeOf(error) });
    onBroken();
  };
  const queue = writeQueue(term);
  if (queue) {
    const write = queue._innerWrite.bind(queue);
    queue._innerWrite = (...args) => {
      if (broken) return;
      try {
        write(...args);
      } catch (error) {
        breakDown('write', error);
      }
    };
  } else tellUnknown();
  const resize = term.resize.bind(term);
  term.resize = (cols, rows) => {
    if (broken) return;
    try {
      resize(cols, rows);
    } catch (error) {
      return breakDown('resize', error);
    }
    if (keepSecondScreenInSize(term) === 'unknown') tellUnknown();
    else if (lacksLines(term)) breakDown('lines');
  };
}
