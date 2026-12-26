import type { DatabaseSync } from 'node:sqlite';
import type { SpaceEntry } from '@conduit/protocol/network/directory';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { reconnectDelay } from '@conduit/protocol/reconnect';
import { wireName } from '@conduit/workspace/space-sync';

export interface LocalProject {
  id: string;
  name: string;
  /** Another person's space that somebody started an agent in here. */
  theirs: boolean;
  /** The last Cloud space it was, for whoever signs in here next. */
  cloud: CloudMark | null;
}
/** `owner`: a person's id, or null for somebody who isn't known any more but isn't the one who was signed in. */
export interface CloudMark {
  owner: string | null;
  space: string;
}
interface Deps {
  db: DatabaseSync;
  /** Whoever is signed in. */
  owner: string;
  /** `was`: the space of mine the project was. */
  adopt(
    name: string,
    was: string | undefined,
    signal: AbortSignal,
  ): Promise<NetworkResult<{ id: string } | { gone: true }>>;
  /** Deletes a local project as a person does. */
  remove(project: string): void;
  /** Makes a local project, for another person's space or one of mine. Synchronous, so two starts can't both make one. */
  create(name: string, theirs: boolean): string | null;
  /** Remembers with the project itself whose space it is, because what is known here ends with the sign-in. */
  claim(project: string, cloud: CloudMark): void;
  /** Gives a project the name its space has in the Cloud. */
  rename(project: string, name: string): void;
  changed(): void;
}
/** The Cloud lists no more spaces than this, so from a full list nothing can be concluded about the rest. */
const LISTED_MAX = 1000;

/**
 * Which Cloud space each local project is. It is remembered by id, so a new name changes no pair, and the Cloud's name is
 * the project's. Only a project that has no space yet goes by its name: the same name is the same space on all of the
 * owner's machines.
 */
export function createSpaces({ db, owner, adopt, create, claim, rename, remove, changed }: Deps) {
  db.exec(`CREATE TABLE IF NOT EXISTS engine_shared_spaces(
 project TEXT PRIMARY KEY,space TEXT NOT NULL UNIQUE) STRICT;
 CREATE TABLE IF NOT EXISTS engine_own_projects(
 project TEXT PRIMARY KEY,space TEXT NOT NULL) STRICT`);
  function pairs(table: 'engine_shared_spaces' | 'engine_own_projects') {
    const put = db.prepare(`INSERT OR REPLACE INTO ${table} VALUES(?,?)`);
    const drop = db.prepare(`DELETE FROM ${table} WHERE project=?`);
    const rows = db.prepare(`SELECT project,space FROM ${table}`).all();
    const known = new Map(rows.map((row) => [String(row.project), String(row.space)]));
    return {
      known,
      set(project: string, space: string) {
        put.run(project, space);
        known.set(project, space);
      },
      delete(project: string) {
        drop.run(project);
        known.delete(project);
      },
    };
  }
  const shared = pairs('engine_shared_spaces');
  const mine = pairs('engine_own_projects');
  const stop = new AbortController();
  /** Local projects by their name on the wire. */
  let projects = new Map<string, string>();
  /** Whose they are, as far as that was ever known. */
  let marks = new Map<string, { owner: string | null; space: string | null }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let running: Promise<void> | undefined;
  let making = false;
  /** Projects of a space that was deleted. They get no other one, also where the store can't remove them yet. */
  const buried = new Set<string>();
  /** Whether the last list of projects had them all. */
  let whole = false;

  const foreign = (local: string) => {
    const mark = marks.get(local);
    return mark !== undefined && mark.owner !== owner;
  };
  function id(local: string) {
    if (!projects.has(local)) return null;
    const theirs = shared.known.get(local);
    return theirs ?? (foreign(local) ? null : mine.known.get(local)) ?? null;
  }
  /**
   * My projects without a space, each with its name. Another person's may have none either: a friend's after I signed
   * in again, or those of whoever was signed in here before me. By its name it would become mine, and everyone in my
   * space of that name would see its sessions.
   */
  const loose = () =>
    [...projects].filter(([local]) => !foreign(local) && !buried.has(local) && id(local) === null);
  const was = (local: string) => {
    const mark = marks.get(local);
    return (mark?.owner === owner && mark.space) || undefined;
  };
  function link(local: string, space: string, whose: string) {
    (whose === owner ? mine : shared).set(local, space);
    const mark = { owner: whose, space };
    marks.set(local, mark);
    claim(local, mark);
  }
  const projectOf = (space: string) =>
    [...projects.keys()].find((local) => id(local) === space) ?? null;

  async function drain() {
    try {
      while (!stop.signal.aborted) {
        const first = loose()[0];
        if (!first) return;
        const [next, before] = [first[1], was(first[0])];
        const result = await adopt(next, before, stop.signal);
        if (stop.signal.aborted) return;
        if (!result.ok) throw Error('Space unavailable');
        attempts = 0;
        const asked = loose().filter(([local, name]) => name === next && was(local) === before);
        if ('gone' in result.value) {
          for (const [local] of asked) {
            buried.add(local);
            // A damaged list of projects is nothing to delete from.
            if (whole) remove(local);
          }
        } else {
          // One without a mark is the same space by its name, whatever the first one asked about.
          const named = loose().filter(([, name]) => name === next);
          for (const [local] of named) link(local, result.value.id, owner);
          if (named.length) changed();
        }
      }
    } catch {
      if (stop.signal.aborted) return;
      timer = setTimeout(() => {
        timer = undefined;
        void pump();
      }, reconnectDelay(attempts++));
      timer.unref();
    }
  }
  function pump() {
    if (timer || making || stop.signal.aborted) return Promise.resolve();
    running ??= drain().finally(() => {
      running = undefined;
      // One may have come after it had looked for the last time.
      if (loose().length) return pump();
    });
    return running;
  }
  function make(name: string, space: string, whose: string) {
    // Making a project announces it. It isn't mine to adopt until it is known whose space it is.
    making = true;
    try {
      const local = create(name, whose !== owner);
      if (local === null) return null;
      projects.set(local, name);
      link(local, space, whose);
      changed();
      return local;
    } finally {
      making = false;
      void pump();
    }
  }
  /** The Cloud's names, as last heard: only a change is taken, so a list from before a rename can't undo it. */
  const heard = new Map<string, string>();
  function follow(directory: readonly SpaceEntry[]) {
    for (const space of directory) {
      const locals = [...projects].filter(([local]) => id(local) === space.id);
      if (locals.length === 0 || heard.get(space.id) === space.name) continue;
      heard.set(space.id, space.name);
      for (const [local, name] of locals)
        if (name !== wireName(space.name)) rename(local, space.name);
    }
  }
  /**
   * Called before the Cloud's list is asked for. What it returns takes the list and lets go of spaces that are gone,
   * except those that were found since.
   */
  function reading() {
    const before = [shared, mine].map((kept) => ({ kept, spaces: new Map(kept.known) }));
    return (directory: readonly SpaceEntry[]) => {
      if (stop.signal.aborted) return Promise.resolve();
      follow(directory);
      if (directory.length >= LISTED_MAX) return Promise.resolve();
      const listed = new Set(directory.map((space) => space.id));
      const gone = before.flatMap(({ kept, spaces }) =>
        [...spaces]
          .filter(([local, space]) => kept.known.get(local) === space && !listed.has(space))
          .map(
            ([local]) =>
              () =>
                kept.delete(local),
          ),
      );
      return forget(gone);
    };
  }
  function forget(gone: readonly (() => void)[]) {
    for (const drop of gone) drop();
    if (gone.length) changed();
    return pump();
  }
  return {
    id,
    /** An event says what changed; the list isn't read again for it. */
    told(spaces: readonly SpaceEntry[], gone: readonly string[]) {
      if (stop.signal.aborted) return Promise.resolve();
      follow(spaces);
      return forget(
        [shared, mine].flatMap((kept) =>
          [...kept.known]
            .filter(([, space]) => gone.includes(space))
            .map(
              ([local]) =>
                () =>
                  kept.delete(local),
            ),
        ),
      );
    },
    /** The project that is this space here, as far as this machine knows. */
    projectOf,
    reading,
    /**
     * The project of a space, made here if this machine has none. Null when the space isn't one of the owner's or
     * `guard`, which asks whether the caller may use it, says no.
     */
    async forStart(
      space: string,
      directory: readonly SpaceEntry[],
      guard: () => boolean,
    ): Promise<string | null> {
      const entry = directory.find((s) => s.id === space);
      if (!entry || (entry.owner !== owner && !entry.people.includes(owner))) return null;
      const name = wireName(entry.name);
      const unsettled = () => entry.owner === owner && loose().some(([, n]) => n === name);
      if (projectOf(space) === null && unsettled()) await pump();
      if (stop.signal.aborted || !guard()) return null;
      const known = projectOf(space);
      if (known !== null) return known;
      // It was this space before a sign-out.
      for (const [local, mark] of marks)
        if (mark.space === space && projects.has(local) && id(local) === null) {
          link(local, space, entry.owner);
          changed();
          return local;
        }
      // The project of that name may be this very space, so a second one isn't made until the Cloud has said.
      return unsettled() ? null : make(name, space, entry.owner);
    },
    /** Without a `complete` list nothing is let go of. */
    sync(list: readonly LocalProject[], complete = true) {
      projects = new Map(list.map((p) => [p.id, wireName(p.name)]));
      whole = complete;
      const unsaid: [string, CloudMark][] = [];
      marks = new Map(
        list.flatMap(({ id: local, theirs, cloud }) => {
          if (cloud) return [[local, cloud] as const];
          const other = shared.known.get(local) ?? null;
          const own = theirs || other ? null : mine.known.get(local);
          if (!theirs && !other && !own) return [];
          const space = other ?? own ?? null;
          const whose = own ? owner : null;
          // Known here since before projects were marked.
          if (space) unsaid.push([local, { owner: whose, space }]);
          return [[local, { owner: whose, space }] as const];
        }),
      );
      if (!making && complete)
        for (const kept of [shared, mine])
          for (const project of [...kept.known.keys()])
            if (!projects.has(project)) kept.delete(project);
      for (const [local, mark] of unsaid) claim(local, mark);
      return pump();
    },
    close() {
      stop.abort();
      clearTimeout(timer);
    },
  };
}
