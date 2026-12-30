import { parentPort } from 'node:worker_threads';
import type { WindowsPtyInfo } from '@conduit/workspace/protocol';
import type { SearchedRing } from '../../sessions/scrollback-persistence';
import { matchLines, type TerminalMatch, terminalLines } from './terminal-lines';

export type ToLinesWorker =
  | { type: 'forget'; session: string }
  | {
      type: 'search';
      id: number;
      session: string;
      /** Which part of its ring, kept apart. */
      part?: 'all' | 'launch';
      /** Left out when the lines of this ring are kept here already. */
      ring?: SearchedRing;
      windowsPty?: WindowsPtyInfo | null;
      term: string;
      matchCase?: boolean;
    };
export type FromLinesWorker =
  /** The search of `id` has begun, which starts its time. */
  | { id: number; begun: true }
  | { id: number; matches: TerminalMatch[]; more: boolean }
  /** The lines were left out of the message, but are no longer kept here. */
  | { id: number; missing: true }
  | { id: number; failed: true };

/** Characters kept of all terminals together. The most that one can have is about an eighth of it. */
export const KEPT_LENGTH = 32_000_000;

export function createLinesHandler(
  reply: (message: FromLinesWorker) => void,
  keptLength = KEPT_LENGTH,
) {
  /** The one searched last is last. As one text: single lines would each hold their whole padded row. */
  const kept = new Map<string, { text: string; lost: boolean }>();
  function keep(key: string, held: { text: string; lost: boolean }) {
    kept.delete(key);
    kept.set(key, held);
    let length = 0;
    for (const { text } of kept.values()) length += text.length;
    for (const [oldest, { text }] of kept) {
      if (length <= keptLength) return;
      kept.delete(oldest);
      length -= text.length;
    }
  }
  /** One message at a time, so that a forget never lands inside the replay it is meant to drop. */
  let turn: Promise<void> = Promise.resolve();
  async function handle(message: ToLinesWorker) {
    if (message.type === 'forget') {
      for (const part of ['all', 'launch']) kept.delete(`${part}\0${message.session}`);
      return;
    }
    const { id, session, part = 'all', ring, windowsPty, term, matchCase } = message;
    const key = `${part}\0${session}`;
    reply({ id, begun: true });
    try {
      let held = kept.get(key);
      if (ring) {
        const { lines, lost } = await terminalLines(ring, windowsPty);
        held = { text: lines.join('\n'), lost };
      }
      if (!held) return reply({ id, missing: true });
      keep(key, held);
      const { matches, more } = matchLines(held.text.split('\n'), term, matchCase);
      reply({ id, matches, more: more || held.lost });
    } catch {
      kept.delete(key);
      // The error can quote the output. The asker counts the terminal as skipped.
      reply({ id, failed: true });
    }
  }
  return (message: ToLinesWorker) => {
    turn = turn.then(() => handle(message));
    return turn;
  };
}

const port = parentPort;
if (port)
  port.on(
    'message',
    createLinesHandler((message) => port.postMessage(message)),
  );
