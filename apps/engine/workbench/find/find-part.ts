import type { RemoteAction } from '@conduit/protocol/network/access';
import { buildMatcher } from '@conduit/workspace/content-search';
import {
  FIND_LIMITS,
  type FindHit,
  type FindQuery,
  type FindReply,
  findRequest,
} from '@conduit/workspace/contracts/find';
import type { SessionView } from '@conduit/workspace/contracts/server-protocol';
import { folderKey } from '@conduit/workspace/folder-key';
import { presentRoots } from '@conduit/workspace/session-folders';
import { searchRootAllowed } from '@conduit/workspace/workbench/search-scope';
import { z } from 'zod';
import { permitted, resolvedOnce, type WindowScope } from '../git/scope';
import { type ClientPart, type Held, type Outbound, parsed } from '../part';
import type { ProjectSources } from '../project-part';
import { fileAccess, readableFiles } from '../search/file-access';
import { bestNames } from './find-files';
import {
  askerKey,
  findTerminals,
  type TerminalHistory,
  type TerminalSearch,
} from './find-terminals';
import { findText } from './find-text';

/** How long an answer waits for something to say. */
const ANSWER_MS = 250;
/** A first scan of the repositories that takes longer goes on without the search waiting for it. */
const SCAN_MS = 1500;
// The answer around the hits: the braces, `end` and `skipped`.
const AROUND_BYTES = 64;

export interface FindPartDeps {
  scope: WindowScope;
  /** The sessions this client is shown, as they are now. */
  sessions(): readonly SessionView[];
  may(action: RemoteAction, session: string): boolean;
  sources(): ProjectSources;
  /** The asker is at this computer. */
  local?: boolean;
  /** Absent where this engine keeps no terminals. */
  terminals?: { history: TerminalHistory; search: TerminalSearch };
  /** Whose client this is: the regex searches of one person take turns. */
  person?: string;
  /** Ends the file or text search of each person, shared by all windows so that each has one at a time. */
  folderSearches?: Map<string, () => void>;
  /** How long one search may take; `FIND_LIMITS.ms` when left out. */
  ms?: number;
  warn(message: string): void;
}

interface Folder {
  root: string;
  session: string;
}

interface Search {
  id: string;
  query: FindQuery;
  /** Found and not yet answered. */
  queue: FindHit[];
  found: number;
  seen: Set<string>;
  /** What each hit is seen as. */
  keys: WeakMap<FindHit, string>;
  /** The session of each folder or terminal that could not be searched. */
  failed: string[];
  /** For each terminal with hits: whether a search would still find them. */
  covered: Map<string, () => boolean>;
  /** The search itself failed, so it is not known what was left unsearched. */
  broke: boolean;
  cut: boolean;
  /** A hit that is larger than one answer by itself was left out. */
  leftOut: boolean;
  /** Some folder was not read to its end for lack of time. */
  late: boolean;
  end?: FindReply['end'];
  wake: Set<() => void>;
  /** One answer is made at a time. */
  turn: Promise<unknown>;
  timer?: ReturnType<typeof setTimeout>;
  until: number;
}

const stopped = (): FindReply => ({ hits: [], end: 'stopped', skipped: 0 });

/** One search over the agents for one window. See docs/plans/2026-12-28-search.plan.md, "Access". */
export function createFindPart(d: FindPartDeps): ClientPart {
  let current: Search | undefined;
  let closed = false;
  /** Settles once the last answer with hits has left: one at a time waits to be sent. */
  let unsent: Promise<void> = Promise.resolve();
  const over = (s: Search) => closed || s !== current || s.end !== undefined;

  function wake(s: Search) {
    for (const run of [...s.wake]) run();
  }
  function finish(s: Search, end: NonNullable<FindReply['end']>) {
    if (s.end !== undefined) return;
    s.end = end;
    clearTimeout(s.timer);
    wake(s);
  }
  function drop() {
    const old = current;
    current = undefined;
    if (!old) return;
    old.queue = [];
    old.end = undefined;
    finish(old, 'stopped');
  }
  function add(s: Search, key: string, hit: FindHit) {
    if (over(s)) return;
    if (s.seen.has(key)) {
      // A folder inside another scores the same file higher, so the better one waits in its place.
      if (hit.kind !== 'files') return;
      const at = s.queue.findIndex((waiting) => s.keys.get(waiting) === key);
      const waiting = s.queue[at];
      if (waiting?.kind !== 'files' || waiting.score >= hit.score) return;
      s.queue[at] = hit;
      s.keys.set(hit, key);
      return;
    }
    s.seen.add(key);
    s.keys.set(hit, key);
    s.found += 1;
    s.queue.push(hit);
    // Ends the search here, so no further folder or terminal is read. Not for file names: a better one can come from
    // any folder, so they are all gone through.
    if (s.found === FIND_LIMITS.all && s.query.kind !== 'files') finish(s, 'limit');
  }

  /** The folders of the sessions whose files this client may read, each once. */
  function foldersOf(query: FindQuery): Folder[] {
    const folders = new Map<string, Folder>();
    for (const view of d.sessions()) {
      const { id } = view;
      if (query.session !== undefined && id !== query.session) continue;
      if (!d.may('files.read', id)) continue;
      for (const root of [...(view.homeMissing ? [] : [view.home]), ...presentRoots(view)]) {
        const key = folderKey(root);
        if (folders.has(key) || !searchRootAllowed(view, root) || !permitted(d.scope, root, id))
          continue;
        folders.set(key, { root, session: id });
      }
    }
    return [...folders.values()];
  }

  async function searchFolders(s: Search) {
    const { kind, term, matchCase, wholeWord, regex } = s.query;
    const text = { text: term, matchCase, wholeWord, regex };
    if (kind === 'text' && 'error' in buildMatcher(text)) return finish(s, 'invalid');
    const folders = foldersOf(s.query);
    if (!folders.length) return;
    const sources = d.sources();
    const scans = sources.ready([...new Set(folders.map((folder) => folder.session))]);
    if (scans) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise((resolve) => {
        timer = setTimeout(resolve, SCAN_MS);
      });
      await Promise.race([scans, limit]).finally(() => clearTimeout(timer));
    }
    const cancelled = () => over(s);
    const failed = (folder: Folder) => {
      s.failed.push(folder.session);
      // Without the error: it can quote a path.
      d.warn('A folder could not be searched');
    };

    async function searchText(found: (Folder & { files: { abs: string; rel: string }[] })[]) {
      const ms = s.until - Date.now();
      if (ms <= 0 || cancelled()) return;
      const result = await findText(found, text, { ms, cancelled, person: d.person });
      if (cancelled()) return;
      for (const { folder, abs, rel, line, column, text, at } of result.matches) {
        const { root, session } = found[folder];
        const key = `${folderKey(abs)}\0${line}\0${column}`;
        add(s, key, { kind: 'text', session, root, path: abs, rel, line, column, text, at });
      }
      s.cut ||= result.more;
      if (result.failed) found.forEach(failed);
      wake(s);
      // Not ended here: a folder searched beside this one still has its hits to bring.
      s.late ||= result.late;
    }

    async function load(folder: Folder) {
      const meta = await sources.listing(folder.root);
      const canRead = await fileAccess(d.scope, folder.session);
      s.cut ||= meta.capped;
      return { meta, canRead };
    }
    const forRegex: (Folder & { files: { abs: string; rel: string }[] })[] = [];
    async function search(folder: Folder) {
      const { meta, canRead } = await load(folder);
      if (cancelled()) return;
      if (kind === 'files') {
        const { found, more } = await bestNames(meta.files, term, canRead, cancelled);
        for (const { abs, rel, score } of found)
          add(s, folderKey(abs), { kind, ...folder, path: abs, rel, score });
        // Folders end in any order, and what waits is answered best first.
        s.queue.sort(
          (a, b) => (b.kind === 'files' ? b.score : 0) - (a.kind === 'files' ? a.score : 0),
        );
        // What is left out here may come again from another folder, with a better score.
        for (const left of s.queue.splice(FIND_LIMITS.all)) s.seen.delete(s.keys.get(left) ?? '');
        s.cut ||= more || s.found > FIND_LIMITS.all;
        wake(s);
        return;
      }
      const files = await readableFiles(meta.files, (file) => file.abs, canRead, cancelled);
      // An expression gets one worker for all folders, so that it has its time once.
      if (regex) forRegex.push({ ...folder, files });
      else await searchText([{ ...folder, files }]);
    }

    let next = 0;
    async function one() {
      while (next < folders.length && !cancelled()) {
        const folder = folders[next++];
        try {
          await search(folder);
        } catch {
          failed(folder);
        }
      }
    }
    await Promise.all([one(), one()]);
    if (forRegex.length) await searchText(forRegex);
  }

  async function searchTerminals(s: Search) {
    const { terminals } = d;
    if (!terminals) return;
    const { term, matchCase, session } = s.query;
    const views = d
      .sessions()
      .filter((view) => (session === undefined || view.id === session) && d.may('view', view.id));
    await findTerminals(
      terminals,
      views,
      { term, matchCase, local: d.local, person: d.person },
      () => over(s),
      (id, result, covered) => {
        if (!result) {
          s.failed.push(id);
          return;
        }
        s.covered.set(id, covered);
        for (const [n, { text, at, sameBelow }] of result.matches.entries())
          add(s, `${id}\0${n}`, { kind: 'terminal', session: id, text, at, sameBelow });
        s.cut ||= result.more;
        wake(s);
      },
    );
  }

  function takeTurn(s: Search) {
    const searches = d.folderSearches;
    if (!searches) return;
    const person = askerKey(d.local, d.person);
    searches.get(person)?.();
    const end = () => {
      s.queue = [];
      finish(s, 'stopped');
    };
    searches.set(person, end);
    // Once it has ended by itself, what it found stays to be asked for.
    s.wake.add(function over() {
      if (s.end === undefined) return;
      s.wake.delete(over);
      if (searches.get(person) === end) searches.delete(person);
    });
  }

  function start(id: string, query: FindQuery, outbound?: Outbound) {
    drop();
    const s: Search = {
      id,
      query,
      queue: [],
      found: 0,
      seen: new Set(),
      keys: new WeakMap(),
      failed: [],
      covered: new Map(),
      broke: false,
      cut: false,
      leftOut: false,
      late: false,
      wake: new Set(),
      turn: Promise.resolve(),
      until: Date.now() + (d.ms ?? FIND_LIMITS.ms),
    };
    current = s;
    if (query.kind !== 'terminal') takeTurn(s);
    s.timer = setTimeout(() => finish(s, 'time'), d.ms ?? FIND_LIMITS.ms);
    const search = query.kind === 'terminal' ? searchTerminals : searchFolders;
    void search(s).then(
      () => finish(s, s.late ? 'time' : s.cut ? 'limit' : 'all'),
      () => {
        // Without the error, which can quote a path or a line.
        d.warn('A search failed');
        s.broke = true;
        finish(s, 'all');
      },
    );
    return answer(s, outbound);
  }

  function something(s: Search) {
    if (s.queue.length || s.end !== undefined) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const run = () => {
        clearTimeout(timer);
        s.wake.delete(run);
        resolve();
      };
      const timer = setTimeout(run, ANSWER_MS);
      s.wake.add(run);
    });
  }

  /**
   * The next part. Access is asked again for every hit and every skipped place, and whether a terminal's waiting hits
   * would still be found, all as it is now.
   */
  async function part(s: Search, outbound?: Outbound): Promise<FindReply> {
    await something(s);
    await unsent;
    if (closed || s !== current) return stopped();
    const shown = new Map(d.sessions().map((view) => [view.id, view]));
    const realPath = resolvedOnce();
    const readable = (session: string) => shown.has(session) && d.may('files.read', session);
    const may = (hit: FindHit) => {
      const view = shown.get(hit.session);
      if (!view) return false;
      if (hit.kind === 'terminal') return d.may('view', hit.session);
      return (
        d.may('files.read', hit.session) &&
        searchRootAllowed(view, hit.root) &&
        permitted(d.scope, hit.path, hit.session, 'files.read', realPath)
      );
    };
    const covered = new Map<string, boolean>();
    /** A terminal whose waiting hits are dropped counts as skipped, so the answer reads as incomplete. */
    const stillFound = (session: string) => {
      let still = covered.get(session);
      if (still === undefined) {
        still = s.covered.get(session)?.() ?? false;
        covered.set(session, still);
        if (!still && !s.failed.includes(session)) s.failed.push(session);
      }
      return still;
    };
    const hits: FindHit[] = [];
    let bytes = AROUND_BYTES;
    let taken = 0;
    for (const hit of s.queue) {
      if (may(hit) && (hit.kind !== 'terminal' || stillFound(hit.session))) {
        const size = Buffer.byteLength(JSON.stringify(hit)) + 1;
        if (AROUND_BYTES + size > FIND_LIMITS.part) {
          // Its paths make it so large, and a cut path would open nothing.
          s.leftOut = true;
        } else {
          if (bytes + size > FIND_LIMITS.part) break;
          bytes += size;
          hits.push(hit);
        }
      }
      taken += 1;
    }
    s.queue.splice(0, taken);
    if (outbound && hits.length) {
      unsent = outbound.sent;
      const held = new Map<string, Held>();
      for (const { kind, session } of hits) {
        const action = kind === 'terminal' ? 'view' : 'files.read';
        held.set(`${action}\0${session}`, { session, action });
      }
      outbound.holds([...held.values()]);
    }
    const mine = s.failed.filter(
      s.query.kind === 'terminal'
        ? (session) => shown.has(session) && d.may('view', session)
        : readable,
    ).length;
    const skipped = mine + (s.broke ? 1 : 0);
    const end = s.end === 'all' && s.leftOut ? 'limit' : s.end;
    return { hits, ...(s.queue.length || end === undefined ? {} : { end }), skipped };
  }

  function answer(s: Search, outbound?: Outbound): Promise<FindReply> {
    const made = s.turn.then(() => part(s, outbound));
    // The caller has the failure. The next answer only waits for this one.
    s.turn = made.catch(() => {});
    return made;
  }

  return {
    post: () => null,
    call(name, args, _reach, _reads, outbound) {
      if (name !== 'find') return null;
      return (async () => {
        const [request] = parsed(z.tuple([findRequest]), args);
        if (request.do === 'start') return start(request.id, request.query, outbound);
        if (current?.id !== request.id) return stopped();
        if (request.do === 'next') return answer(current, outbound);
        drop();
        return stopped();
      })();
    },
    close() {
      drop();
      closed = true;
    },
  };
}
