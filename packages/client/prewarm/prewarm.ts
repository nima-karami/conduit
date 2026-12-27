import type { ReadTreeRequest, ReadTreeResult } from '@conduit/workspace/contracts/read-tree';
import type { FileDiffDTO } from '@conduit/workspace/protocol';
import type { WarmTarget } from './warm-diffs';
import { createWarmTree, type WarmRequest, type WarmTree, type WarmTreesDeps } from './warm-trees';

// Reads ahead for the sessions on screen, one request at a time and never before a person's own.
// See docs/specs/2026-12-26-session-prewarm.md §2.

const OPEN_MS = 300;
const NO_OUTPUT_MS = 1000;
/** Longer than a person waits for an answer, so a lost one can't stop the warming for ever. */
const ASKED_MS = 30_000;

export interface ShownSession {
  id: string;
  folders: readonly string[];
  /** It has a terminal that will show something. */
  live: boolean;
  openFile?: string;
}
export interface PrewarmDeps extends WarmTreesDeps {
  /** The diffs worth reading for a session; null while that isn't known. */
  recent(session: string): WarmTarget[] | null;
  /** Null when no answer came. */
  readDiff(target: WarmTarget): Promise<FileDiffDTO | null>;
  warmed(session: string, target: WarmTarget, doc: FileDiffDTO): void;
  /** Null when no answer came, or the machine can't. */
  readTree(request: ReadTreeRequest): Promise<ReadTreeResult | null>;
  /** The window is in the background. */
  hidden(): boolean;
}

interface Shown {
  session: ShownSession;
  since: number;
  output: boolean;
  /** Chosen once each time it is opened: an agent that keeps writing isn't followed. */
  diffs: WarmTarget[] | null;
}
/** `owner`: the tree, or the session of a diff. Once that is gone, the answer isn't wanted. */
interface Job {
  owner: WarmTree | string;
  /** Resolves to what the answer does. */
  run(): Promise<() => void>;
}

export function createPrewarm(d: PrewarmDeps) {
  /** In the order they are served: the focused one first. */
  let shown: Shown[] = [];
  const trees = new Map<string, WarmTree>();
  const asked = new Map<string, number>();
  let busy: Job | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const startsAt = ({ session, since, output }: Shown) =>
    since + (session.live && !output ? NO_OUTPUT_MS : OPEN_MS);

  const treeJob = (owner: WarmTree, { request, answer }: WarmRequest): Job => ({
    owner,
    async run() {
      const result = await d.readTree(request).catch(() => null);
      return () => answer(result);
    },
  });
  function diffJob(one: Shown): Job | null {
    const { id, folders } = one.session;
    if (!d.trees.hasRoom() || !folders.some((folder) => trees.get(folder)?.ready())) return null;
    one.diffs ??= d.recent(id);
    const target = one.diffs?.shift();
    if (!target) return null;
    return {
      owner: id,
      async run() {
        const doc = await d.readDiff(target);
        return () => doc && d.warmed(id, target, doc);
      },
    };
  }
  function next(now: number): Job | null {
    // What is on screen is out of date, so this is as urgent as what a person asks for.
    for (const { session } of shown)
      for (const folder of session.folders) {
        const tree = trees.get(folder);
        const request = tree?.current(now);
        if (tree && request) return treeJob(tree, request);
      }
    if (d.hidden() || asked.size) return null;
    for (const one of shown) {
      if (now < startsAt(one)) continue;
      for (const folder of one.session.folders) {
        const tree = trees.get(folder);
        const request = tree?.next(now, one.session.openFile);
        if (tree && request) return treeJob(tree, request);
      }
    }
    for (const one of shown) {
      const job = now >= startsAt(one) && diffJob(one);
      if (job) return job;
    }
    return null;
  }
  function wakeAt(now: number): number {
    const times = [
      ...[...trees.values()].flatMap((tree) => tree.wakeAt() ?? []),
      ...shown.map(startsAt),
      ...[...asked.values()].map((at) => at + ASKED_MS),
    ];
    // What is due but has to wait goes on when what it waits for is over.
    return Math.min(...times.filter((at) => at > now));
  }
  function pump() {
    clearTimeout(timer);
    timer = undefined;
    if (busy) return;
    const now = Date.now();
    for (const [key, at] of asked) if (now >= at + ASKED_MS) asked.delete(key);
    const found = next(now);
    if (found) return void send(found);
    const at = wakeAt(now);
    if (Number.isFinite(at)) timer = setTimeout(pump, at - now);
  }
  async function send(job: Job) {
    busy = job;
    const apply = await job.run();
    // What it was for left the screen, and its place was given away.
    if (busy !== job) return;
    busy = null;
    apply();
    pump();
  }

  function leave(gone: (root: string) => boolean) {
    for (const [root, tree] of trees) {
      if (!gone(root)) continue;
      trees.delete(root);
      tree.release();
      if (busy?.owner === tree) busy = null;
    }
  }
  function setShown(now: Shown[]) {
    shown = now;
    const owner = busy?.owner;
    if (typeof owner === 'string' && !shown.some(({ session }) => session.id === owner))
      busy = null;
  }
  const stopUnknown = d.trees.onUnknown((root, rel) => {
    trees.get(root)?.unknown(rel);
    pump();
  });

  return {
    /** The sessions on screen, the focused one first. */
    show(sessions: readonly ShownSession[]) {
      const now = Date.now();
      const open = sessions.map((session) => {
        const before = shown.find((one) => one.session.id === session.id);
        return { since: now, output: false, diffs: null, ...before, session };
      });
      setShown(open);
      const wanted = new Set(sessions.flatMap(({ folders }) => folders));
      leave((root) => !wanted.has(root));
      for (const root of wanted) if (!trees.has(root)) trees.set(root, createWarmTree(d, root));
      pump();
    },
    /**
     * Access to these is gone: an answer that still comes is not wanted.
     * A folder that another session on screen has stays.
     */
    lost(gone: (id: string) => boolean) {
      setShown(shown.filter(({ session }) => !gone(session.id)));
      const wanted = new Set(shown.flatMap(({ session }) => session.folders));
      leave((root) => !wanted.has(root));
    },
    output(id: string) {
      const one = shown.find(({ session }) => session.id === id);
      if (!one || one.output) return;
      one.output = true;
      pump();
    },
    /** A person waits for this answer. */
    asked(key: string) {
      asked.set(key, Date.now());
      pump();
    },
    answered(key: string) {
      if (asked.delete(key)) pump();
    },
    fsChanged(folders: readonly string[], dirs?: readonly string[]) {
      for (const tree of trees.values()) tree.changed(Date.now(), folders, dirs);
      pump();
    },
    /** The machine of these projects is connected. */
    back(there: (root: string) => boolean) {
      for (const [root, tree] of trees) if (there(root)) tree.back(Date.now());
      pump();
    },
    /** Something that made it wait may be over. */
    pump,
    dispose() {
      setShown([]);
      leave(() => true);
      stopUnknown();
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
