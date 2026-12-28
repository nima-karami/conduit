/** An agent that closes itself is stopped only once it has its answer, or after this long without one. */
const HEARD_MS = 1_000;

const PING = 'conduit-closing:';

/**
 * A program can be killed between the answer's write and its read. MCP clients answer every ping
 * in turn, so the reply to one sent after the answer says the answer was read.
 */
export function createSelfCloses(deps: {
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}) {
  const going = new Map<string, { heard: Promise<void>; end(): void }>();
  const end = (sessionId: string) => {
    going.get(sessionId)?.end();
    going.delete(sessionId);
  };
  return {
    begin(sessionId: string): void {
      if (going.has(sessionId)) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      going.set(sessionId, { heard: promise, end: resolve });
    },
    /** Nothing is waited for any more: it was heard, refused, or its connection is gone. */
    end,
    /** Call once the answer is written. */
    ask(sessionId: string, send: (line: string) => void): void {
      if (going.has(sessionId))
        send(JSON.stringify({ jsonrpc: '2.0', id: PING + sessionId, method: 'ping' }));
    },
    /** Whether the line answers a ping of ours. It is not a request, so nobody else may see it. */
    take(line: string): boolean {
      if (!line.includes(PING)) return false;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return false;
      }
      if (typeof message !== 'object' || message === null || 'method' in message) return false;
      if (!('id' in message) || typeof message.id !== 'string' || !message.id.startsWith(PING))
        return false;
      end(message.id.slice(PING.length));
      return true;
    },
    /** null when the session is not closing itself, so any other close waits for nothing. */
    heard(sessionId: string): Promise<void> | null {
      const it = going.get(sessionId);
      if (!it) return null;
      const timer = deps.setTimer(() => end(sessionId), HEARD_MS);
      return it.heard.finally(() => deps.clearTimer(timer));
    },
  };
}
