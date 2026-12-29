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
  | { id: number; failed: true };

export function createLinesHandler(reply: (message: FromLinesWorker) => void) {
  const kept = new Map<string, Awaited<ReturnType<typeof terminalLines>>>();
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
      if (ring) kept.set(key, await terminalLines(ring, windowsPty));
      const held = kept.get(key);
      if (!held) return reply({ id, failed: true });
      const { matches, more } = matchLines(held.lines, term, matchCase);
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
