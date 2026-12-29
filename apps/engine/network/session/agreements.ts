import type { DatabaseSync } from 'node:sqlite';
import type { Directory } from '@conduit/protocol/network/directory';
import { z } from 'zod';

const people = z.array(z.object({ id: z.string(), name: z.string() }));
const ids = z.array(z.string());
export type SpacePerson = z.infer<typeof people>[number];
interface Deps {
  db: DatabaseSync;
  /** Whoever is signed in. */
  owner: string;
  /** Only direct grants count here. A snapshot can still place a session in a space it just left. */
  sees(person: string, session: string | null): boolean;
  /** Who is in a space could not be saved. Told once until a save works again. */
  unsaved(): void;
}

/**
 * Who the owner agreed may see each session through its space, and who is in those spaces. Both outlive a restart, also
 * one without the Cloud. The Cloud compares again as it writes, so an old list here can only ask too often or too late.
 */
export function createAgreements({ db, owner, sees, unsaved }: Deps) {
  db.exec(`CREATE TABLE IF NOT EXISTS engine_agreed(
 session TEXT PRIMARY KEY,space TEXT NOT NULL,people TEXT NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS engine_space_people(
 space TEXT PRIMARY KEY,people TEXT NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS engine_named_agreement(
 session TEXT PRIMARY KEY,space TEXT NOT NULL,people TEXT NOT NULL) STRICT`);
  const keep = db.prepare('INSERT OR REPLACE INTO engine_agreed VALUES(?,?,?)');
  const drop = db.prepare('DELETE FROM engine_agreed WHERE session=?');
  const readNamed = db.prepare(
    'SELECT people FROM engine_named_agreement WHERE session=? AND space=?',
  );
  const writeNamed = db.prepare('INSERT OR REPLACE INTO engine_named_agreement VALUES(?,?,?)');
  const clearNamed = db.prepare('DELETE FROM engine_named_agreement WHERE session=?');
  const named = (session: string, space: string): string[] => {
    const row = readNamed.get(session, space);
    return row ? ids.parse(JSON.parse(String(row.people))) : [];
  };
  const learn = db.prepare('INSERT OR REPLACE INTO engine_space_people VALUES(?,?)');
  const unlearn = db.prepare('DELETE FROM engine_space_people WHERE space=?');
  const agreed = new Map(
    db
      .prepare('SELECT * FROM engine_agreed')
      .all()
      .map((row) => [
        String(row.session),
        { space: String(row.space), people: ids.parse(JSON.parse(String(row.people))) },
      ]),
  );
  const members = new Map(
    db
      .prepare('SELECT * FROM engine_space_people')
      .all()
      .map((row) => [String(row.space), people.parse(JSON.parse(String(row.people)))]),
  );
  const agreedTo = (session: string | null, space: string) => {
    const kept = session === null ? undefined : agreed.get(session);
    return kept?.space === space ? kept.people : [];
  };
  function covered(session: string | null, also: readonly string[] = []) {
    // A direct move keeps consent for the people in both spaces. Taking out forgets it.
    const current = session === null ? undefined : agreed.get(session);
    const known = new Set([...(current?.people ?? []), ...also]);
    return (person: string) => known.has(person) || sees(person, session);
  }
  function agree(
    session: string,
    space: string,
    who: readonly string[],
    confirmed: readonly string[] = [],
  ) {
    const kept = agreed.get(session);
    if (kept && kept.space !== space) clearNamed.run(session);
    if (confirmed.length) {
      const people = [
        ...new Set([...named(session, space), ...confirmed.filter((id) => who.includes(id))]),
      ];
      writeNamed.run(session, space, JSON.stringify(people));
    }
    if (kept?.space === space && JSON.stringify(kept.people) === JSON.stringify(who)) return;
    keep.run(session, space, JSON.stringify(who));
    agreed.set(session, { space, people: [...who] });
  }
  let failing = false;
  function remember(directory: Pick<Directory, 'spaces' | 'people'>) {
    let saved = false;
    const names = new Map(directory.people.map((person) => [person.id, person.name]));
    const listed = new Set(directory.spaces.map((space) => space.id));
    for (const space of [...members.keys()])
      if (!listed.has(space)) {
        unlearn.run(space);
        members.delete(space);
      }
    for (const space of directory.spaces) {
      const next = space.people
        .filter((id) => id !== owner)
        .map((id) => ({ id, name: names.get(id) ?? 'Someone' }));
      if (JSON.stringify(members.get(space.id)) === JSON.stringify(next)) continue;
      learn.run(space.id, JSON.stringify(next));
      members.set(space.id, next);
      saved = true;
    }
    // A list with nothing new to save says nothing about the disk.
    if (saved) failing = false;
  }
  return {
    /** A full disk must not cost the caller the rest of the news. What wasn't saved is tried again at the next call. */
    heard(directory: Pick<Directory, 'spaces' | 'people'>) {
      try {
        remember(directory);
      } catch {
        if (!failing) unsaved();
        failing = true;
      }
    },
    /** Who would newly see this session in that space, as far as this machine knows. Null for a new session. */
    gains(session: string | null, space: string): SpacePerson[] {
      const seen = covered(session);
      return (members.get(space) ?? []).filter(({ id }) => !seen(id));
    },
    /** Everyone in the space who may see the session once these were agreed to. */
    agreeing(session: string | null, space: string, confirmed: readonly string[]): string[] {
      const known = members.get(space);
      if (!known) return [...confirmed];
      return known.map(({ id }) => id).filter(covered(session, confirmed));
    },
    agree,
    openedBeside(session: string, opener: string, space: string) {
      // The opener's direct session grants were never permission to share the child.
      const inherited = named(opener, space);
      const current = members.get(space);
      const confirmed = current
        ? inherited.filter((id) => current.some((person) => person.id === id))
        : inherited;
      agree(session, space, confirmed, confirmed);
    },
    agreedTo,
    named,
    forget(session: string) {
      clearNamed.run(session);
      if (agreed.delete(session)) drop.run(session);
    },
    sessions: () => [...agreed.keys()],
  };
}
