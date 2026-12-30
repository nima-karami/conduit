import * as z from '@conduit/protocol/zod-mini';
import { digest, id, name, sessionId, time } from './result';

export const LIBRARY_FILE_BYTES = 1024 * 1024;
export const LIBRARY_CHANGE_BYTES = 16 * 1024 * 1024;
export const LIBRARY_BYTES = 500 * 1024 * 1024;

const oid = z.string().check(z.regex(/^[0-9a-f]{64}$/));
const path = z.string().check(z.minLength(1), z.maxLength(1024));
export const actor = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('person'), id }),
  /** An edit in a connected folder: the person's own access, but nobody signed in to make it. */
  z.strictObject({ kind: z.literal('folder'), machine: id, person: id }),
  z.strictObject({ kind: z.literal('agent'), machine: id, session: sessionId, person: id }),
]);
export type Actor = z.infer<typeof actor>;
export const fileContent = z.union([
  z.strictObject({ text: z.string().check(z.maxLength(LIBRARY_FILE_BYTES)) }),
  z.strictObject({ base64: z.base64().check(z.maxLength(Math.ceil(LIBRARY_FILE_BYTES / 3) * 4)) }),
]);
export const fileChange = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('put'),
    path,
    previous: z.nullable(oid),
    content: fileContent,
  }),
  z.strictObject({ kind: z.literal('delete'), path, previous: oid }),
  z.strictObject({ kind: z.literal('rename'), from: path, to: path, previous: oid }),
]);
export type FileChange = z.infer<typeof fileChange>;

export const changeRequest = z.strictObject({
  id,
  /** The agent session it comes from. The Cloud takes the person from the caller, never from here. */
  session: z.optional(sessionId),
  base: time,
  reason: z.string().check(z.maxLength(2000)),
  files: z.array(fileChange).check(z.minLength(1), z.maxLength(4096)),
});
export const libraryChange = z.extend(z.omit(changeRequest, { session: true }), {
  /** Empty once the content is gone: declined, withdrawn, or every file in it erased. */
  files: z.array(fileChange).check(z.maxLength(4096)),
  author: actor,
  /** SHA-256 over base and files as canonical JSON. */
  digest,
  at: time,
  state: z.enum(['pending', 'out_of_date', 'approved', 'declined', 'withdrawn']),
  declineReason: z.optional(z.string().check(z.maxLength(2000))),
});
export type LibraryChange = z.infer<typeof libraryChange>;
export const libraryVersion = z.strictObject({
  n: time,
  parent: time,
  author: actor,
  approvedBy: id,
  at: time,
  note: z.string().check(z.maxLength(2000)),
  commit: oid,
});
export type LibraryVersion = z.infer<typeof libraryVersion>;
export const treeEntry = z.strictObject({
  path,
  oid,
  size: time,
  kind: z.enum(['skill', 'instructions', 'doc', 'other']),
});
export const collection = z.strictObject({
  id,
  name,
  paths: z.array(path).check(z.maxLength(1000)),
  agentRoles: z.array(z.string().check(z.maxLength(64))).check(z.maxLength(64)),
  spaces: z.array(id).check(z.maxLength(1000)),
  people: z
    .array(
      z.strictObject({
        id,
        level: z.enum(['read', 'read-propose']),
        agentsToo: z.boolean(),
      }),
    )
    .check(z.maxLength(1000)),
});
export type Collection = z.infer<typeof collection>;
export const appliedState = z.strictObject({
  machine: id,
  harness: z.enum(['claude', 'codex']),
  version: z.nullable(time),
  state: z.enum(['waiting', 'applying', 'up_to_date', 'conflict', 'not_installed', 'offline']),
});
export type AppliedState = z.infer<typeof appliedState>;
export const frictionEntry = z.strictObject({
  id,
  what: z.string().check(z.trim(), z.minLength(1), z.maxLength(4000)),
  project: z.optional(name),
  causes: z.optional(z.string().check(z.maxLength(4000))),
  by: actor,
  at: time,
  handled: z.boolean(),
  /** The Library change that dealt with it. */
  change: z.optional(id),
});

const none = z.strictObject({});
/** WebAuthn's own JSON. The browser and the server library validate it. */
export const webauthnJson = z.record(z.string(), z.unknown());

/** Every path is under `/v2/library/:network/`. */
export const libraryRoutes = {
  'GET current': { body: none, result: z.nullable(libraryVersion) },
  'GET versions/:n/tree': { body: none, result: z.array(treeEntry) },
  'GET versions/:n/file': { body: none, query: z.strictObject({ path }), result: fileContent },
  'GET history': {
    body: none,
    query: z.strictObject({ before: z.optional(z.coerce.number().check(z.int())) }),
    result: z.array(libraryVersion),
  },
  'POST restore': {
    body: z.strictObject({
      id: z.optional(id),
      version: time,
      paths: z.array(path).check(z.maxLength(4096)),
    }),
    result: libraryChange,
  },
  'GET changes': {
    body: none,
    result: z.array(
      z.extend(z.omit(libraryChange, { files: true }), {
        names: z.array(path).check(z.maxLength(3)),
        count: z.int().check(z.nonnegative()),
      }),
    ),
  },
  'GET pending-approvals': {
    body: none,
    result: z.strictObject({
      rows: z
        .array(z.strictObject({ id, title: z.string().check(z.maxLength(2000)) }))
        .check(z.maxLength(100)),
      more: z.boolean(),
    }),
  },
  'GET changes/:id': { body: none, result: libraryChange },
  'POST changes': { body: changeRequest, result: libraryChange },
  'POST changes/:id/approve-options': {
    body: none,
    result: z.strictObject({ digest, options: webauthnJson }),
  },
  'POST changes/:id/approve': {
    body: z.strictObject({ assertion: webauthnJson }),
    result: libraryVersion,
  },
  'POST changes/:id/decline': {
    body: z.strictObject({ reason: z.optional(z.string().check(z.maxLength(2000))) }),
    result: none,
  },
  'POST changes/:id/withdraw': { body: none, result: none },
  'POST erase-options': {
    /** Without `paths` the passkey covers the recommended ones; ask again when the person changes the choice. */
    body: z.strictObject({
      path,
      paths: z.optional(z.array(path).check(z.minLength(1), z.maxLength(1000))),
    }),
    result: z.strictObject({
      options: webauthnJson,
      /** Exactly what the passkey covers. */
      paths: z.array(path).check(z.minLength(1), z.maxLength(1000)),
      /** This item's own history, and exact copies of it in any version. */
      recommended: z.array(path).check(z.minLength(1), z.maxLength(1000)),
      /** Other files that hold or once held the same content. They stay unless chosen. */
      sameContent: z.array(path).check(z.maxLength(1000)),
    }),
  },
  'POST erase': {
    body: z.strictObject({
      path,
      paths: z.array(path).check(z.minLength(1), z.maxLength(1000)),
      assertion: webauthnJson,
    }),
    result: libraryVersion,
  },
  'GET collections': { body: none, result: z.array(collection) },
  'GET collections/:id/connect': {
    body: none,
    result: z.pick(collection, { id: true, paths: true }),
  },
  'PUT collections/:id': {
    body: z.extend(collection, { expected: z.optional(z.nullable(collection)) }),
    result: collection,
  },
  'DELETE collections/:id': {
    body: z.strictObject({ expected: z.optional(collection) }),
    result: none,
  },
  'GET applied': { body: none, result: z.array(appliedState) },
  'PUT applied': {
    body: z.array(z.omit(appliedState, { machine: true })).check(z.maxLength(2)),
    result: none,
  },
  /** Newest first, 100 at a time; `?before=` takes the last id of the page above. */
  'GET friction': {
    body: none,
    query: z.strictObject({
      before: z.optional(id),
      session: z.optional(sessionId),
      handled: z.optional(z.enum(['true', 'false'])),
    }),
    result: z.strictObject({
      entries: z.array(frictionEntry).check(z.maxLength(100)),
      more: z.boolean(),
    }),
  },
  'POST friction': {
    body: z.extend(z.omit(frictionEntry, { by: true, at: true, handled: true, change: true }), {
      session: z.optional(sessionId),
    }),
    result: none,
  },
  'PATCH friction/:id': {
    body: z.strictObject({ handled: z.boolean(), change: z.optional(id) }),
    result: none,
  },
} as const;
