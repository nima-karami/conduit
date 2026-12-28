import { CHANNEL_WINDOW } from '@conduit/protocol/network/channel';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { mergeNews, newsKey } from './merge-news';
import { made, type Outgoing } from './outbox';

/** On their way before the next is made. A larger message goes, and holds up those after it. */
const UNDER_WAY_BYTES = 128 * 1024;
/** The files and folders whose state it tells. Search results and the source index tell nobody how a file is now. */
function subjects(message: HostToWebview): string[] {
  switch (message.type) {
    case 'fileContent':
    case 'fileDiff':
      return [message.doc.path];
    case 'dirEntries':
    case 'fileChanged':
    case 'git:headBlobResult':
    case 'git:blameResult':
      return [message.path];
    case 'fsChanged':
      return [message.root, ...message.folders];
    case 'repoDelta':
      // A whole one replaces all repositories of its session, also those it doesn't name.
      return [`session ${message.sessionId}`, ...Object.keys(message.repos)];
    case 'git:historyResult':
    case 'git:refsResult':
    case 'git:switchResult':
      return message.repoRoot ? [message.repoRoot] : [];
    case 'plan:doc':
    case 'plan:comments':
    case 'review:notes':
      return [message.root];
    default:
      return [];
  }
}
const within = (path: string, folder: string) =>
  path === folder ||
  (path.startsWith(folder) && (/[\\/]$/.test(folder) || /[\\/]/.test(path[folder.length])));

type Entry = {
  key: string | null;
  paths: string[];
  /** Each looks once more at who may have it, so news that became one message is still judged by its parts. */
  makes: Outgoing[];
  settled: { done(): void; failed(error: unknown): void }[];
};
const sameSubject = (a: Entry, b: Entry) =>
  a.paths.some((one) => b.paths.some((other) => within(one, other) || within(other, one)));

/**
 * One window's messages to another device, in the order they were made. News that still waits is told together with
 * later news of the same subject.
 */
export function createSendQueue(whole: (message: HostToWebview, text: string) => Promise<boolean>) {
  let queue: Entry[] = [];
  let closed = false;
  let filling = false;
  let under = 0;
  let bytes = 0;

  function close() {
    closed = true;
    for (const { settled } of queue) for (const { done } of settled) done();
    queue = [];
  }

  async function leave(entry: Entry): Promise<void> {
    try {
      let message: HostToWebview | null = null;
      for (const make of entry.makes) {
        const one = made(make);
        if (one) message = message ? mergeNews(message, one) : one;
      }
      if (message) {
        const text = JSON.stringify({ message });
        const size = Buffer.byteLength(text);
        under += 1;
        bytes += size;
        try {
          if (!(await whole(message, text))) close();
        } finally {
          under -= 1;
          bytes -= size;
        }
      }
      for (const { done } of entry.settled) done();
    } catch (error) {
      for (const { failed } of entry.settled) failed(error);
    }
    fill();
  }

  function fill() {
    // Making a message can send another.
    if (filling) return;
    filling = true;
    try {
      while (under < CHANNEL_WINDOW && bytes < UNDER_WAY_BYTES) {
        const entry = queue.shift();
        if (!entry) return;
        void leave(entry);
      }
    } finally {
      filling = false;
    }
  }

  function add(entry: Entry): void {
    if (entry.key)
      for (const one of queue.toReversed()) {
        if (one.key === entry.key) {
          one.makes.push(...entry.makes);
          one.paths = [...new Set([...one.paths, ...entry.paths])];
          one.settled.push(...entry.settled);
          return;
        }
        // Joined to an older one, it would pass this.
        if (sameSubject(one, entry)) break;
      }
    queue.push(entry);
  }

  return {
    /** `about` says what it will be. Without it the message is never joined with another. */
    send(message: Outgoing, about?: HostToWebview): Promise<void> {
      if (closed) return Promise.resolve();
      const of = about ?? (typeof message === 'function' ? undefined : message);
      return new Promise((done, failed) => {
        add({
          key: of ? newsKey(of) : null,
          paths: of ? subjects(of) : [],
          makes: [message],
          settled: [{ done, failed }],
        });
        fill();
      });
    },
    close,
  };
}
