import * as z from 'zod';
import { digest, id, name, sessionId, time } from './result';

export const LIBRARY_FILE_BYTES = 1024 * 1024;
export const LIBRARY_CHANGE_BYTES = 16 * 1024 * 1024;
export const LIBRARY_BYTES = 500 * 1024 * 1024;

const oid = z.string().regex(/^[0-9a-f]{64}$/);
const path = z.string().min(1).max(1024);
export const actor = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('person'), id }),
  /** An edit in a connected folder: the person's own access, but nobody signed in to make it. */
  z.strictObject({ kind: z.literal('folder'), machine: id, person: id }),
  z.strictObject({ kind: z.literal('agent'), machine: id, session: sessionId, person: id }),
]);
export type Actor = z.infer<typeof actor>;
export const fileContent = z.union([
  z.strictObject({ text: z.string().max(LIBRARY_FILE_BYTES) }),
  z.strictObject({ base64: z.base64().max(Math.ceil(LIBRARY_FILE_BYTES / 3) * 4) }),
]);
export const fileChange = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('put'),
    path,
    previous: oid.nullable(),
    content: fileContent,
  }),
  z.strictObject({ kind: z.literal('delete'), path, previous: oid }),
  z.strictObject({ kind: z.literal('rename'), from: path, to: path, previous: oid }),
]);
export type FileChange = z.infer<typeof fileChange>;

export const changeRequest = z.strictObject({
  id,
  /** The agent session it comes from. The Cloud takes the person from the caller, never from here. */
  session: sessionId.optional(),
  base: time,
  reason: z.string().max(2000),
  files: z.array(fileChange).min(1).max(4096),
});
export const libraryChange = changeRequest.omit({ session: true }).extend({
  /** Empty once the content is gone: declined, withdrawn, or every file in it erased. */
  files: z.array(fileChange).max(4096),
  author: actor,
  /** SHA-256 over base and files as canonical JSON. */
  digest,
  at: time,
  state: z.enum(['pending', 'out_of_date', 'approved', 'declined', 'withdrawn']),
  declineReason: z.string().max(2000).optional(),
});
export type LibraryChange = z.infer<typeof libraryChange>;
export const libraryVersion = z.strictObject({
  n: time,
  parent: time,
  author: actor,
  approvedBy: id,
  at: time,
  note: z.string().max(2000),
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
  paths: z.array(path).max(1000),
  agentRoles: z.array(z.string().max(64)).max(64),
  spaces: z.array(id).max(1000),
  people: z
    .array(
      z.strictObject({
        id,
        level: z.enum(['read', 'read-propose']),
        agentsToo: z.boolean(),
      }),
    )
    .max(1000),
});
export type Collection = z.infer<typeof collection>;
export const appliedState = z.strictObject({
  machine: id,
  harness: z.enum(['claude', 'codex']),
  version: time.nullable(),
  state: z.enum(['waiting', 'applying', 'up_to_date', 'conflict', 'not_installed', 'offline']),
});
export type AppliedState = z.infer<typeof appliedState>;
export const frictionEntry = z.strictObject({
  id,
  what: z.string().trim().min(1).max(4000),
  project: name.optional(),
  causes: z.string().max(4000).optional(),
  by: actor,
  at: time,
  handled: z.boolean(),
  /** The Library change that dealt with it. */
  change: id.optional(),
});

const none = z.strictObject({});
/** WebAuthn's own JSON. The browser and the server library validate it. */
export const webauthnJson = z.record(z.string(), z.unknown());

/** Every path is under `/v2/library/:network/`. */
export const libraryRoutes = {
  'GET current': { body: none, result: libraryVersion.nullable() },
  'GET versions/:n/tree': { body: none, result: z.array(treeEntry) },
  'GET versions/:n/file': { body: none, query: z.strictObject({ path }), result: fileContent },
  'GET history': {
    body: none,
    query: z.strictObject({ before: z.coerce.number().int().optional() }),
    result: z.array(libraryVersion),
  },
  'POST restore': {
    body: z.strictObject({ id: id.optional(), version: time, paths: z.array(path).max(4096) }),
    result: libraryChange,
  },
  'GET changes': {
    body: none,
    result: z.array(
      libraryChange
        .omit({ files: true })
        .extend({ names: z.array(path).max(3), count: z.int().nonnegative() }),
    ),
  },
  'GET pending-approvals': {
    body: none,
    result: z.strictObject({
      rows: z.array(z.strictObject({ id, title: z.string().max(2000) })).max(100),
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
    body: z.strictObject({ reason: z.string().max(2000).optional() }),
    result: none,
  },
  'POST changes/:id/withdraw': { body: none, result: none },
  'POST erase-options': {
    /** Without `paths` the passkey covers the recommended ones; ask again when the person changes the choice. */
    body: z.strictObject({ path, paths: z.array(path).min(1).max(1000).optional() }),
    result: z.strictObject({
      options: webauthnJson,
      /** Exactly what the passkey covers. */
      paths: z.array(path).min(1).max(1000),
      /** This item's own history, and exact copies of it in any version. */
      recommended: z.array(path).min(1).max(1000),
      /** Other files that hold or once held the same content. They stay unless chosen. */
      sameContent: z.array(path).max(1000),
    }),
  },
  'POST erase': {
    body: z.strictObject({ path, paths: z.array(path).min(1).max(1000), assertion: webauthnJson }),
    result: libraryVersion,
  },
  'GET collections': { body: none, result: z.array(collection) },
  'GET collections/:id/connect': { body: none, result: collection.pick({ id: true, paths: true }) },
  'PUT collections/:id': {
    body: collection.extend({ expected: collection.nullable().optional() }),
    result: collection,
  },
  'DELETE collections/:id': {
    body: z.strictObject({ expected: collection.optional() }),
    result: none,
  },
  'GET applied': { body: none, result: z.array(appliedState) },
  'PUT applied': { body: z.array(appliedState.omit({ machine: true })).max(2), result: none },
  /** Newest first, 100 at a time; `?before=` takes the last id of the page above. */
  'GET friction': {
    body: none,
    query: z.strictObject({
      before: id.optional(),
      session: sessionId.optional(),
      handled: z.enum(['true', 'false']).optional(),
    }),
    result: z.strictObject({ entries: z.array(frictionEntry).max(100), more: z.boolean() }),
  },
  'POST friction': {
    body: frictionEntry
      .omit({ by: true, at: true, handled: true, change: true })
      .extend({ session: sessionId.optional() }),
    result: none,
  },
  'PATCH friction/:id': {
    body: z.strictObject({ handled: z.boolean(), change: id.optional() }),
    result: none,
  },
} as const;
