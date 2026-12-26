import { randomUUID } from 'node:crypto';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { messageParts } from './message-parts';

export type Part = { id: string; more: boolean; body: string };
/** Each answers once the event has left, or false when nobody will get it. */
export interface OutboxPort {
  whole(message: HostToWebview): Promise<boolean>;
  /** Absent when the way out cuts messages up itself. */
  part?(part: Part): Promise<boolean>;
}

/** A message, or what makes it once it can leave: a list that waited could show what its reader has lost since. */
export type Outgoing = HostToWebview | (() => HostToWebview | null);
export const made = (message: Outgoing) => (typeof message === 'function' ? message() : message);

/**
 * One window's messages, in the order they were made: an old read of a file must not land after a newer one. It waits
 * for each part to leave, because the pipe drops a connection with too much unsent. Several at once were no faster.
 */
export function createOutbox(port: OutboxPort) {
  const queue: { message: Outgoing; done(): void; failed(error: unknown): void }[] = [];
  let busy = false;
  let closed = false;

  async function deliver(message: HostToWebview): Promise<boolean> {
    const { part } = port;
    if (!part) return port.whole(message);
    const parts = messageParts(message);
    let body = parts.next();
    let after = parts.next();
    if (after.done) return port.whole(message);
    const id = randomUUID();
    while (!body.done) {
      if (closed) return false;
      if (!(await part({ id, more: !after.done, body: body.value }))) return false;
      body = after;
      after = parts.next();
    }
    return true;
  }

  async function run(): Promise<void> {
    busy = true;
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        const ready = closed ? null : made(next.message);
        if (ready && !(await deliver(ready))) close();
        next.done();
      } catch (error) {
        next.failed(error);
      }
    }
    busy = false;
  }

  function close(): void {
    closed = true;
    for (const { done } of queue.splice(0)) done();
  }

  return {
    /** Settles once the message has left, or never will. Rejects when this one could not be sent; the next still are. */
    send(message: Outgoing): Promise<void> {
      if (closed) return Promise.resolve();
      return new Promise((done, failed) => {
        queue.push({ message, done, failed });
        if (!busy) void run();
      });
    },
    close,
  };
}
