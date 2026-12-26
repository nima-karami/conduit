import type { ReadTreeRequest, ReadTreeResult } from '@conduit/workspace/contracts/read-tree';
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
  /** Null when no answer came, or the machine can't. */
  readTree(request: ReadTreeRequest): Promise<ReadTreeResult | null>;
  /** The window is in the background. */
  hidden(): boolean;
}

export function createPrewarm(d: PrewarmDeps) {
  /** In the order they are served: the focused one first. */
  let shown: { session: ShownSession; since: number; output: boolean }[] = [];
  const trees = new Map<string, WarmTree>();
  const asked = new Map<string, number>();
  let busy: { tree: WarmTree } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const startsAt = ({ session, since, output }: (typeof shown)[number]) =>
    since + (session.live && !output ? NO_OUTPUT_MS : OPEN_MS);

  function next(now: number): { tree: WarmTree; request: WarmRequest } | null {
    // What is on screen is out of date, so this is as urgent as what a person asks for.
    for (const { session } of shown)
      for (const folder of session.folders) {
        const tree = trees.get(folder);
        const request = tree?.current(now);
        if (tree && request) return { tree, request };
      }
    if (d.hidden() || asked.size) return null;
    for (const one of shown) {
      if (now < startsAt(one)) continue;
      for (const folder of one.session.folders) {
        const tree = trees.get(folder);
        const request = tree?.next(now, one.session.openFile);
        if (tree && request) return { tree, request };
      }
    }
    return null;
  }
  function wakeAt(now: number): number {
    return Math.min(
      ...[...trees.values()].map((tree) => tree.wakeAt() ?? Number.POSITIVE_INFINITY),
      ...shown.map(startsAt).filter((at) => at > now),
      ...[...asked.values()].map((at) => at + ASKED_MS),
    );
  }
  function pump() {
    clearTimeout(timer);
    timer = undefined;
    if (busy) return;
    const now = Date.now();
    for (const [key, at] of asked) if (now >= at + ASKED_MS) asked.delete(key);
    const found = next(now);
    if (found) return void send(found.tree, found.request);
    const at = wakeAt(now);
    // What is due but has to wait goes on when what it waits for is over.
    if (Number.isFinite(at) && at > now) timer = setTimeout(pump, at - now);
  }
  async function send(tree: WarmTree, { request, answer }: WarmRequest) {
    const mine = { tree };
    busy = mine;
    const result = await d.readTree(request).catch(() => null);
    // Its project left the screen, and its place was given away.
    if (busy !== mine) return;
    busy = null;
    answer(result);
    pump();
  }

  function leave(gone: (root: string) => boolean) {
    for (const [root, tree] of trees) {
      if (!gone(root)) continue;
      trees.delete(root);
      tree.release();
      if (busy?.tree === tree) busy = null;
    }
  }
  const stopUnknown = d.trees.onUnknown((root, rel) => {
    trees.get(root)?.unknown(rel);
    pump();
  });

  return {
    /** The sessions on screen, the focused one first. */
    show(sessions: readonly ShownSession[]) {
      const now = Date.now();
      shown = sessions.map((session) => {
        const before = shown.find((one) => one.session.id === session.id);
        return { session, since: before?.since ?? now, output: before?.output ?? false };
      });
      const wanted = new Set(sessions.flatMap(({ folders }) => folders));
      leave((root) => !wanted.has(root));
      for (const root of wanted) if (!trees.has(root)) trees.set(root, createWarmTree(d, root));
      pump();
    },
    /** Access to these is gone: an answer that still comes is not wanted. */
    leave,
    /** The same for one session. A folder that another one on screen has stays. */
    lost(id: string) {
      shown = shown.filter(({ session }) => session.id !== id);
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
    /** Something that made it wait may be over. */
    pump,
    dispose() {
      shown = [];
      leave(() => true);
      stopUnknown();
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
export type Prewarm = ReturnType<typeof createPrewarm>;
