import { CHANNEL_WINDOW } from '@conduit/protocol/network/channel';
import { isTimed } from '@conduit/workspace/contracts/load-times';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { stopwatch } from './load-times';
import { mergeNews, newsKey } from './merge-news';
import { made, type Outgoing } from './outbox';

/** On their way before the next is made. A larger message goes, and holds up those after it. */
const UNDER_WAY_BYTES = 128 * 1024;
/** One place is only for a file that was clicked, so that it needn't wait until another message has arrived. */
const PLACES = CHANNEL_WINDOW - 1;
/** So many of a higher class may pass one that waits. Then the one that waits longest goes: within 16 messages. */
const IN_A_ROW = 3;

type Class = 'click' | 'read' | 'news';

/**
 * What was only read. The result of an action stays in line with the news: the app looks for a new session in the
 * list that was sent before it.
 */
const READS = new Set<HostToWebview['type']>([
  'fileContent',
  'dirEntries',
  'fileDiff',
  'git:commitDiffResult',
  'git:rangeDiffResult',
  'git:historyResult',
  'git:blameResult',
  'git:headBlobResult',
  'git:refsResult',
  'git:resolveRangeResult',
  'searchResults',
  'contentSearchResults',
  'projectFiles',
  'resolveModuleResult',
  'md:imageResult',
]);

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

/** Of those, what a file's text has to wait for: its own state, and a list of a folder above it, where it can be new,
 * moved or gone. Nothing in the app makes a text from what git says. */
function subjectsForText(message: HostToWebview): string[] {
  switch (message.type) {
    case 'fsChanged':
      return message.dirs ?? subjects(message);
    case 'fileContent':
    case 'fileDiff':
    case 'fileChanged':
    case 'dirEntries':
    case 'git:headBlobResult':
    case 'git:blameResult':
      return subjects(message);
    default:
      return [];
  }
}

type Entry = {
  class: Class;
  key: string | null;
  paths: string[];
  pathsForText: string[];
  /** The file whose text it brings. */
  text: string | null;
  /** Only a tab waits for it, so nobody does once that is closed. */
  forTab: boolean;
  /** Whether it tells of other access or other folders, which change what any path means. */
  moves: () => boolean;
  /** Each looks once more at who may have it, so news that became one message is still judged by its parts. */
  makes: Outgoing[];
  settled: { done(): void; failed(error: unknown): void }[];
  waited: () => number | null;
  /** What had left when it came, without what was still on its way. */
  arrivedBefore: number;
};
const sameSubject = (a: Entry, b: Entry) =>
  a.paths.some((one) => b.paths.some((other) => within(one, other) || within(other, one)));
function goesBefore(older: Entry, newer: Entry): boolean {
  const { text } = newer;
  if (newer.class !== 'news' && older.moves()) return true;
  if (text === null) return sameSubject(older, newer);
  return older.pathsForText.some((path) => within(text, path));
}

/**
 * One window's messages to another device. A clicked file goes first, the newest click before older ones, then what
 * was read, then news. Two messages about the same file or folder keep their order, but a file's text may pass what
 * git says about its repository.
 */
export function createSendQueue(
  whole: (message: HostToWebview, text: string, click: boolean) => Promise<boolean>,
) {
  let queue: Entry[] = [];
  /** Under way, the oldest first. Which answer belongs to which nobody can tell, as a later one can be done first. */
  const reads = new Map<string, { click: boolean; closed: boolean }[]>();
  let shown: ReadonlySet<string> = new Set();
  let closed = false;
  let filling = false;
  let under = 0;
  let bytes = 0;
  /** In the place kept for a click. */
  let kept = 0;
  let clicks = 0;
  let others = 0;
  /** Only what this window got, so a guest learns nothing from the count about what it may not see. */
  let gone = 0;

  function close() {
    closed = true;
    for (const { settled } of queue) for (const { done } of settled) done();
    queue = [];
  }

  /** What must leave before it, or itself. */
  function firstFor(entry: Entry): Entry {
    let first = entry;
    for (;;) {
      const older = queue.slice(0, queue.indexOf(first)).find((one) => goesBefore(one, first));
      if (!older) return first;
      first = older;
    }
  }

  function next(): { entry: Entry; kept: boolean } | null {
    const click = queue.findLast((one) => one.class === 'click');
    if (under >= PLACES || bytes >= UNDER_WAY_BYTES)
      return click && !kept && bytes < 2 * UNDER_WAY_BYTES
        ? { entry: firstFor(click), kept: true }
        : null;
    if (click && clicks < IN_A_ROW) {
      clicks += 1;
      return { entry: firstFor(click), kept: false };
    }
    clicks = 0;
    if (click) return { entry: queue[0], kept: false };
    const read = queue.find((one) => one.class === 'read');
    const news = queue.find((one) => one.class === 'news');
    if (read && (!news || others < IN_A_ROW)) {
      others = news ? others + 1 : 0;
      return { entry: firstFor(read), kept: false };
    }
    others = 0;
    return news ? { entry: firstFor(news), kept: false } : null;
  }

  function withWait(message: HostToWebview, entry: Entry): HostToWebview {
    if (!isTimed(message) || !message.times) return message;
    const waited = entry.waited();
    if (waited === null) return message;
    const queue = { queueMs: Math.round(waited), ahead: gone - entry.arrivedBefore };
    return { ...message, times: { ...message.times, ...queue } };
  }

  async function leave(entry: Entry, inKept: boolean): Promise<void> {
    try {
      let message: HostToWebview | null = null;
      for (const make of entry.makes) {
        const one = made(make);
        if (one) message = message ? mergeNews(message, one) : one;
      }
      if (message) {
        message = withWait(message, entry);
        gone += 1;
        const text = JSON.stringify({ message });
        const size = inKept ? 0 : Buffer.byteLength(text);
        if (inKept) kept = Buffer.byteLength(text);
        else under += 1;
        bytes += size;
        try {
          if (!(await whole(message, text, entry.class === 'click'))) close();
        } finally {
          if (inKept) kept = 0;
          else under -= 1;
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
      while (queue.length) {
        const turn = next();
        if (!turn) return;
        queue.splice(queue.indexOf(turn.entry), 1);
        void leave(turn.entry, turn.kept);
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
          one.pathsForText = [...new Set([...one.pathsForText, ...entry.pathsForText])];
          one.settled.push(...entry.settled);
          // The times it brings are those of the newest.
          one.waited = entry.waited;
          one.arrivedBefore = entry.arrivedBefore;
          return;
        }
        // Joined to an older one, it would pass this.
        if (sameSubject(one, entry)) break;
      }
    queue.push(entry);
  }

  return {
    /** `about` says what it will be. Without it the message keeps its place among the news. See `Entry` for `moves`. */
    send(message: Outgoing, about?: HostToWebview, moves = () => false): Promise<void> {
      const of = about ?? (typeof message === 'function' ? undefined : message);
      let kind: Class = of && READS.has(of.type) ? 'read' : 'news';
      let forTab = false;
      if (of?.type === 'fileContent' && of.requestId === undefined) {
        const under = reads.get(of.doc.path) ?? [];
        const wanted = under.filter((read) => !read.closed);
        const unwanted = under.length > 0 && !wanted.length;
        if (wanted.some((read) => read.click)) kind = 'click';
        // The app asks again for what was clicked, but not for a picture it read again by itself.
        forTab = under.length > 0 && under.every((read) => read.click);
        under.shift();
        if (unwanted) return Promise.resolve();
      }
      if (closed) return Promise.resolve();
      return new Promise((done, failed) => {
        add({
          class: kind,
          key: of ? newsKey(of) : null,
          paths: of ? subjects(of) : [],
          pathsForText: of ? subjectsForText(of) : [],
          text: of?.type === 'fileContent' ? of.doc.path : null,
          forTab,
          moves,
          makes: [message],
          settled: [{ done, failed }],
          waited: stopwatch(),
          arrivedBefore: gone - under - (kept ? 1 : 0),
        });
        fill();
      });
    },
    /** A file is being read for a tab. Returns what to call once it was answered. */
    reading(file: string, click: boolean): () => void {
      const read = { click, closed: false };
      const under = reads.get(file) ?? [];
      under.push(read);
      reads.set(file, under);
      return () => {
        if (under.includes(read)) under.splice(under.indexOf(read), 1);
        if (!under.length && reads.get(file) === under) reads.delete(file);
      };
    },
    /**
     * The files with a tab on screen. Nobody waits any more for one that was clicked and has none now: when its agent
     * is shown again, the app asks again. What the app read by itself goes, or it would keep an old picture.
     */
    tabs(files: readonly string[]) {
      const now = new Set(files);
      const gone = (file: string) => shown.has(file) && !now.has(file);
      for (const [file, under] of reads)
        if (gone(file)) for (const read of under) if (read.click) read.closed = true;
      const dropped = queue.filter((one) => one.forTab && one.text !== null && gone(one.text));
      queue = queue.filter((one) => !dropped.includes(one));
      for (const { settled } of dropped) for (const { done } of settled) done();
      shown = now;
    },
    close,
  };
}
