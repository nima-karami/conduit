import { type Level, level, type Resource, type Role } from '@conduit/protocol/network/access';
import type { Directory, PersonEntry, SessionEntry } from '@conduit/protocol/network/directory';

export type Person = PersonEntry;
const rank = (value: Level) => level.options.indexOf(value);
export const within = (wanted: Level, highest: Level) => rank(wanted) <= rank(highest);
export const lowest = (levels: readonly Level[]): Level =>
  levels.reduce((low, next) => (within(low, next) ? low : next), 'control-start');

export const highest = (levels: readonly Level[]): Level =>
  levels.reduce((high, next) => (within(high, next) ? next : high), 'view');

/** What a resource can be given at all, whoever gets it. */
export const levelsOf = (on: Resource): readonly Level[] =>
  on.kind === 'space'
    ? ['view']
    : on.kind === 'session'
      ? ['view', 'control']
      : ['view', 'control', 'control-start'];

/** The Cloud's rule for whom and what someone may assign: fewer permissions, all of them their own. */
export const isBelow = (target: Pick<Role, 'permissions' | 'maxLevel'>, mine: Role | undefined) =>
  mine !== undefined &&
  target.permissions.length < mine.permissions.length &&
  target.permissions.every((one) => mine.permissions.includes(one)) &&
  within(target.maxLevel, mine.maxLevel);

export const resourceKey = (on: Resource) =>
  on.kind === 'session' ? `session ${on.machine} ${on.session}` : `${on.kind} ${on.id}`;

export interface Named {
  readonly on: Resource;
  readonly name: string;
  readonly owner: string;
  /** Of a session. */
  readonly harness?: string;
  /** Of a session: what it was last doing, and whether its machine can be reached. */
  readonly state?: SessionEntry['state'];
  readonly offline?: boolean;
  /** Where it runs. Not for a space. */
  readonly machine?: string;
  /** Of a machine the reader can use. */
  readonly form?: 'full' | 'lite';
}
/** What `on` is called, or null once the reader can't see it. */
export function nameOf(directory: Directory, on: Resource): Named | null {
  if (on.kind === 'space') {
    const space = directory.spaces.find((entry) => entry.id === on.id);
    return space ? { on, name: space.name, owner: space.owner } : null;
  }
  const id = on.kind === 'session' ? on.machine : on.id;
  const machine = directory.machines.find((entry) => entry.id === id);
  if (on.kind === 'machine')
    return machine
      ? {
          on,
          name: machine.name,
          owner: machine.owner,
          machine: machine.name,
          form: machine.access === 'locked' ? undefined : machine.form,
        }
      : null;
  const session = directory.sessions.find(
    (entry) => entry.machine === on.machine && entry.session === on.session,
  );
  return session
    ? {
        on,
        name: session.title,
        owner: machine?.owner ?? '',
        harness: session.harness,
        state: session.state,
        offline: !!machine && 'online' in machine && machine.online === false,
        machine: machine?.name,
      }
    : null;
}

/** Everything of the reader's own that can be shared in `network`. */
export function shareables(directory: Directory, network: string): readonly Named[] {
  const { me } = directory;
  const all: Resource[] = [
    ...directory.spaces
      .filter((space) => space.owner === me && space.network === network)
      .map(({ id }) => ({ kind: 'space' as const, id })),
    ...directory.sessions
      .filter((session) => session.access === 'owner' && session.state !== 'ended')
      .map(({ machine, session }) => ({ kind: 'session' as const, machine, session })),
    ...directory.machines
      .filter((machine) => machine.owner === me)
      .map(({ id }) => ({ kind: 'machine' as const, id })),
  ];
  return all.flatMap((on) => nameOf(directory, on) ?? []);
}

export const roleIn = (person: Person | undefined, network: string) =>
  person?.roles.find((held) => held.network === network)?.role;
export const peopleIn = (directory: Directory, network: string) =>
  directory.people.filter((person) => roleIn(person, network) !== undefined);
