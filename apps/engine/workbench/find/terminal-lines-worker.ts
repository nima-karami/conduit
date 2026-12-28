import { parentPort } from 'node:worker_threads';
import type { WindowsPtyInfo } from '@conduit/workspace/protocol';
import type { ScrollbackRing } from '../../sessions/scrollback-persistence';
import { matchLines, type TerminalMatch, terminalLines } from './terminal-lines';

export type ToLinesWorker =
  | { type: 'forget'; session: string }
  | {
      type: 'search';
      id: number;
      session: string;
      /** Left out when the lines of this ring are kept here already. */
      ring?: ScrollbackRing;
      windowsPty?: WindowsPtyInfo | null;
      term: string;
      matchCase?: boolean;
    };
export type FromLinesWorker =
  | { id: number; matches: TerminalMatch[]; more: boolean }
  | { id: number; failed: true };

export function createLinesHandler(reply: (message: FromLinesWorker) => void) {
  const kept = new Map<string, string[]>();
  /** One message at a time, so that a forget never lands inside the replay it is meant to drop. */
  let turn: Promise<void> = Promise.resolve();
  async function handle(message: ToLinesWorker) {
    if (message.type === 'forget') return void kept.delete(message.session);
    const { id, session, ring, windowsPty, term, matchCase } = message;
    try {
      if (ring) kept.set(session, await terminalLines(ring, windowsPty));
      const lines = kept.get(session);
      reply(lines ? { id, ...matchLines(lines, term, matchCase) } : { id, failed: true });
    } catch {
      kept.delete(session);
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
