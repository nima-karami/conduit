import * as z from '@conduit/protocol/zod-mini';
import { level, resource } from './access';
import { system } from './identity';
import { id, name, sessionId, time } from './result';

/** How many questions wait for an answer. A count only: what is asked stays on its machine. */
export const questionCount = z.optional(z.int().check(z.nonnegative(), z.lte(1000)));

export const machineEntry = z.strictObject({
  id,
  owner: id,
  name,
  system,
  form: z.enum(['full', 'lite']),
  version: z.string().check(z.maxLength(64)),
  online: z.boolean(),
  lastSeen: time,
  remoteAccess: z.boolean(),
  /** Of agents on other machines, waiting here. Only its owner is told. */
  asks: questionCount,
  access: z.enum([...level.options, 'owner']),
  agents: z
    .array(
      z.strictObject({
        cli: z.string().check(z.maxLength(64)),
        state: z.enum(['ready', 'not_signed_in', 'not_installed']),
        /** Whether it can be given a task as it starts. */
        firstMessage: z.boolean(),
        /** Null when it isn't installed or doesn't say. */
        version: z.nullable(z.string().check(z.maxLength(64))),
      }),
    )
    .check(z.maxLength(64)),
});
/** Someone else's machine the reader can't use. Nothing more about it leaves the Cloud. */
export const lockedMachine = z.strictObject({
  id,
  owner: id,
  name,
  access: z.literal('locked'),
});
export type MachineEntry = z.infer<typeof machineEntry> | z.infer<typeof lockedMachine>;

export const sessionAddress = z.strictObject({ machine: id, session: sessionId });
export type SessionAddress = z.infer<typeof sessionAddress>;
export const sessionEntry = z.extend(sessionAddress, {
  title: name,
  space: z.nullable(id),
  harness: z.string().check(z.maxLength(64)),
  state: z.enum(['starting', 'working', 'needs_you', 'idle', 'ended', 'checking']),
  openedBy: z.nullable(sessionAddress),
  controller: z.nullable(id),
  access: z.enum([...level.options, 'owner']),
  /** The grant that applies to the caller's agents, when they can reach this session. */
  agents: z.optional(z.enum([...level.options, 'owner'])),
  /** Display name for a shared session without a corresponding open machine row. */
  machineName: z.optional(name),
  /** The session’s machine is reachable when there is no open machine row. */
  online: z.optional(z.boolean()),
  lastActivity: time,
  /** How many turns it has finished. Smaller than before: its engine started counting again. Missing is 0. */
  turns: z.optional(z.int().check(z.nonnegative())),
  /** Its own open questions. Nobody who may only view is told. */
  asks: questionCount,
});
export type SessionEntry = z.infer<typeof sessionEntry>;

export const connection = z.strictObject({
  kind: z.enum(['leads', 'messages']),
  from: sessionAddress,
  to: sessionAddress,
  task: z.optional(id),
  state: z.enum(['active', 'done', 'cancelled']),
  lastActivity: time,
});
export type Connection = z.infer<typeof connection>;
export const spaceEntry = z.strictObject({
  id,
  network: id,
  name,
  owner: id,
  people: z.array(id).check(z.maxLength(1000)),
});
export type SpaceEntry = z.infer<typeof spaceEntry>;
export const personEntry = z.strictObject({
  id,
  name,
  email: z.optional(z.email().check(z.maxLength(320))),
  picture: z.optional(z.url().check(z.maxLength(2048))),
  /** This person's role in each network the reader shares with them. */
  roles: z.array(z.strictObject({ network: id, role: id })).check(z.maxLength(100)),
  lastSeen: time,
});
export type PersonEntry = z.infer<typeof personEntry>;
export const networkEntry = z.strictObject({ id, name, owner: id });

export const directory = z.strictObject({
  revision: time,
  me: id,
  networks: z.array(networkEntry).check(z.maxLength(100)),
  machines: z.array(z.union([machineEntry, lockedMachine])).check(z.maxLength(1000)),
  sessions: z.array(sessionEntry).check(z.maxLength(10_000)),
  /** How many of the oldest ended sessions were left out to keep this within its size. */
  omittedSessions: z.optional(z.int().check(z.nonnegative())),
  connections: z.array(connection).check(z.maxLength(20_000)),
  spaces: z.array(spaceEntry).check(z.maxLength(1000)),
  people: z.array(personEntry).check(z.maxLength(1000)),
});
export type Directory = z.infer<typeof directory>;

/** An event only says what moved. `from` that isn't the client's revision means: fetch the directory again. */
export const networkEvent = z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('directory'),
    from: time,
    to: time,
    changed: z.partial(z.omit(directory, { revision: true, me: true })),
    removed: z.strictObject({
      machines: z.array(id),
      sessions: z.array(sessionAddress),
      spaces: z.array(id),
      people: z.array(id),
      networks: z.array(id),
    }),
  }),
  z.strictObject({ t: z.literal('presence'), machine: id, online: z.boolean(), at: time }),
  z.strictObject({ t: z.literal('access'), revision: time }),
  z.strictObject({ t: z.literal('mail') }),
  z.strictObject({
    t: z.literal('library'),
    network: id,
    version: time,
    change: z.optional(id),
  }),
  z.strictObject({ t: z.literal('requests'), count: time }),
  /** To the person who asked. */
  z.strictObject({ t: z.literal('request-answered'), on: resource, allowed: z.boolean() }),
  z.strictObject({ t: z.literal('device-signed-in'), device: id }),
  z.strictObject({ t: z.literal('signed-out') }),
  /** To a machine: somebody is looking at how busy it is. */
  z.strictObject({ t: z.literal('load-wanted') }),
]);
export type NetworkEvent = z.infer<typeof networkEvent>;

export const spaceView = z.strictObject({
  sort: z.enum(['recent', 'needs-you', 'name']),
  group: z.enum(['lead', 'machine', 'person', 'state', 'none']),
});
export const preferences = z.strictObject({
  lastView: z.enum(['dashboard', 'editor']),
  showHiddenFolders: z.boolean(),
  spaces: z.record(id, spaceView),
});
export type Preferences = z.infer<typeof preferences>;
