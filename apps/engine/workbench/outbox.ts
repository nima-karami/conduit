import { randomUUID } from 'node:crypto';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { messageParts } from './message-parts';

export type Part = { id: string; more: boolean; body: string };
/** Each answers once the event has left, or false when nobody will get it. */
export interface OutboxPort {
  whole(message: HostToWebview): Promise<boolean>;
  /** Absent when the way out cuts messages up itself. */
  part?(part: Part): Promise<boolean>;
  /**
   * For a way out that keeps the order by itself: settles when one more message may be on its way. Without it each
   * message waits until the one before has left.
   */
  room?(): Promise<void>;
}

/** A message, or what makes it once it can leave: a list that waited could show what its reader has lost since. */
export type Outgoing = HostToWebview | (() => HostToWebview | null);
export const made = (message: Outgoing) => (typeof message === 'function' ? message() : message);

/**
 * One window's messages, in the order they were made: an old read of a file must not land after a newer one.
 * The app on this computer gets one part at a time: its pipe (transport/pipe.ts) stops the events of an app that has
 * too much unread, and a wait there is no round trip. To another device each wait is one, so that way has `room`.
 */
export function createOutbox(port: OutboxPort) {
  type Entry = { message: Outgoing; done(): void; failed(error: unknown): void };
  const queue: Entry[] = [];
  let last = Promise.resolve();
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

  /** It has left only once those before it have: access is watched until then. */
  async function leave({ message, done, failed }: Entry, before: Promise<void>): Promise<void> {
    try {
      const ready = closed ? null : made(message);
      if (ready && !(await deliver(ready))) close();
      await before;
      done();
    } catch (error) {
      await before;
      failed(error);
    }
  }

  async function run(): Promise<void> {
    busy = true;
    while (queue.length) {
      if (port.room) await port.room();
      // It stayed in the queue meanwhile, so that closing lets go of it.
      const next = queue.shift();
      if (!next) break;
      last = leave(next, last);
      if (!port.room) await last;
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
