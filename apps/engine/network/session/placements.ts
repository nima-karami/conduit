import type { Directory, SpaceEntry } from '@conduit/protocol/network/directory';
import type { createAgreements } from './agreements';

/** What the last report that arrived said of each session. Another object for each report. */
export type Reported = ReadonlyMap<string, { space: string | null; agreed: readonly string[] }>;
type Seen = Pick<Directory, 'sessions' | 'spaces' | 'people'>;
interface Deps {
  machine: string;
  owner: string;
  agreements: ReturnType<typeof createAgreements>;
  /** Every session here with its project. */
  sessions(): { id: string; project: string | null }[];
  spaceOf(project: string): string | null;
  projectFor(space: string, spaces: readonly SpaceEntry[]): Promise<string | null>;
  move(session: string, project: string | null): void;
  /** Asks for another report soon. */
  report(): void;
}

/**
 * Brings back what the Dashboard did to this machine's sessions: moved into a space, or taken out. A directory is
 * believed only if it was asked for after the last report arrived, and only while the session is still where that report
 * said. Otherwise an old answer would undo a move made here since.
 */
export function createPlacements(d: Deps) {
  const { agreements } = d;
  let reported: Reported = new Map();
  /** Left out of its space although everyone there was agreed to, and the report that was so. */
  const leftOut = new Map<string, Reported>();

  interface Difference {
    id: string;
    project: string | null;
    here: string | null;
    /** Null when the Cloud has it in no space. */
    there: string | null;
    people: string[];
  }
  function differences(directory: Seen, said: Reported): Difference[] {
    const cloud = new Map(
      directory.sessions.flatMap((s) => (s.machine === d.machine ? [[s.session, s.space]] : [])),
    );
    const others = new Map(
      directory.spaces.map((s) => [s.id, s.people.filter((id) => id !== d.owner)]),
    );
    return d.sessions().flatMap(({ id, project }): Difference[] => {
      const here = project === null ? null : d.spaceOf(project);
      const last = said.get(id);
      const there = cloud.get(id);
      // Not in the Cloud, moved here since, or in a project that has no space yet.
      if (there === undefined || last?.space !== here || (project !== null && here === null))
        return [];
      if (there !== null) {
        const people = others.get(there);
        if (!people) return [];
        const same = JSON.stringify(agreements.agreedTo(id, there)) === JSON.stringify(people);
        return there === here && same ? [] : [{ id, project, there, people, here }];
      }
      const people = here === null ? undefined : others.get(here);
      const mayBeSeen = people?.every((person) => last.agreed.includes(person));
      return mayBeSeen ? [{ id, project, there, people: [], here }] : [];
    });
  }

  return {
    reported: () => reported,
    arrived(next: Reported) {
      reported = next;
    },
    /** Whether a new directory would change anything here. */
    differs: (directory: Seen) => differences(directory, reported).length > 0,
    /** `said`: what had been reported when this directory was asked for. */
    async settle(directory: Seen, said: Reported) {
      const placed = new Set(d.sessions().flatMap((one) => (one.project === null ? [] : [one.id])));
      for (const id of agreements.sessions()) if (!placed.has(id)) agreements.forget(id);
      const found = differences(directory, said);
      for (const id of leftOut.keys())
        if (!found.some((one) => one.id === id && one.there === null)) leftOut.delete(id);
      for (const { id, project, there, people, here } of found) {
        if (there === null) {
          const before = leftOut.get(id);
          // Someone may have left between the report and this answer. The next report then lets it in.
          if (!before || before === said) {
            leftOut.set(id, said);
            d.report();
            continue;
          }
          leftOut.delete(id);
          agreements.forget(id);
          d.move(id, null);
          continue;
        }
        if (there !== here) {
          const target = await d.projectFor(there, directory.spaces);
          const now = d.sessions().find((one) => one.id === id);
          if (target === null || !now || now.project !== project) continue;
          agreements.agree(id, there, people);
          d.move(id, target);
        } else agreements.agree(id, there, people);
      }
    },
  };
}
