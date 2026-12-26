import type { PendingAsk } from '@conduit/workspace/contracts/server-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';

type Closed = Extract<HostToWebview, { type: 'mcp:askClosed' }>;
export type AskNews = Closed | Extract<HostToWebview, { type: 'mcp:ask' }>;

/** The questions agents wait on, for clients on other devices. Desktop hears about them from the engine itself. */
export function createAsks(tell: (news: AskNews) => void) {
  let pending: readonly PendingAsk[] = [];
  const gone = new Map<string, PendingAsk>();

  /** One that was answered ends without a word, and it is still on the screen of everyone who didn't answer. */
  function tellAnswered() {
    for (const { askId, callerSessionId } of gone.values())
      tell({ type: 'mcp:askClosed', askId, callerSessionId, outcome: 'answered' });
    gone.clear();
  }
  return {
    pending: () => pending,
    changed(next: readonly PendingAsk[]) {
      const before = new Set(pending.map((ask) => ask.askId));
      const after = new Set(next.map((ask) => ask.askId));
      for (const ask of pending)
        if (!after.has(ask.askId)) {
          // Any other end is told right after the list has changed, in the same turn.
          if (!gone.size) queueMicrotask(tellAnswered);
          gone.set(ask.askId, ask);
        }
      pending = next;
      for (const ask of next) if (!before.has(ask.askId)) tell({ type: 'mcp:ask', ...ask });
    },
    closed(message: Closed) {
      gone.delete(message.askId);
      tell(message);
    },
  };
}
