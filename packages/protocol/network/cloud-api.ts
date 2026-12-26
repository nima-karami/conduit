import * as z from 'zod';
import { grant, invitePreview, level, resource, role, roleDraft } from './access';
import {
  connection,
  directory,
  machineEntry,
  preferences,
  sessionAddress,
  sessionEntry,
  spaceEntry,
} from './directory';
import {
  admission,
  challenge,
  cloudKeys,
  deviceKind,
  deviceRequest,
  engineRequest,
  joinCode,
  joinState,
  system,
} from './identity';
import { webauthnJson } from './library';
import { machineCapacity, machineFacts, machineIcon, machineLoad } from './machine-facts';
import { mailBatch } from './mail-batch';
import { connectionProof } from './relay';
import { compactJws, digest, id, name, sessionId, snapshotJws, time } from './result';
import { sealedMail } from './tasks';

const none = z.strictObject({});
const assertion = z.strictObject({ assertion: webauthnJson.optional() });

export const deviceEntry = z.strictObject({
  id,
  kind: deviceKind,
  name,
  system: system.nullable(),
  lastSeen: time,
  current: z.boolean(),
});
export const account = z.strictObject({
  id,
  name,
  email: z.email().max(320),
  picture: z.url().max(2048).optional(),
  providers: z.array(z.enum(['github', 'google'])).max(2),
  passkeys: z.array(z.strictObject({ id: z.string().max(1024), name, addedAt: time })).max(50),
  devices: z.array(deviceEntry).max(50),
  /** Networks that must be handed over or deleted before this account can be. */
  owned: z.array(z.strictObject({ id, name, members: time })).max(100),
});
export type Account = z.infer<typeof account>;

const share = z.strictObject({ on: resource, level, agentsToo: z.boolean() });
export const invite = z.strictObject({
  id,
  role: id,
  email: z.email().max(320).nullable(),
  shares: z.array(share).max(100),
  expiresAt: time,
  state: z.enum(['pending', 'confirm']),
  /** Who used a copied link that includes Control and now waits for the inviter. */
  waiting: z.strictObject({ id, name, email: z.email().max(320) }).nullable(),
});
/** Typed facts only. There is no free text, so content can't be recorded by mistake. */
export const activityEntry = z.strictObject({
  id,
  at: time,
  who: id.nullable(),
  what: z.enum([
    'invited',
    'joined',
    'declined',
    'left',
    'removed',
    'role-changed',
    'role-edited',
    'shared',
    'unshared',
    'control-given',
    'control-ended',
    'session-started',
    'session-kept',
    'session-stopped',
    'machine-added',
    'machine-removed',
    'handed-over',
    'library-approved',
    'library-erased',
  ]),
  person: id.optional(),
  on: resource.optional(),
  level: level.optional(),
  role: id.optional(),
});
export type ActivityEntry = z.infer<typeof activityEntry>;
export const accessRequest = z.strictObject({
  id,
  from: id,
  on: resource,
  at: time,
  level: level.optional(),
});

const heartbeatSession = sessionEntry
  .omit({ machine: true, access: true, agents: true, machineName: true })
  .extend({
    session: sessionId,
    /** The Cloud filters these people out before sending the row to clients. */
    refused: z.array(id).max(1000).optional(),
  });
export const heartbeat = z.strictObject({
  machine: z.strictObject({
    name,
    form: z.enum(['full', 'lite']),
    version: z.string().max(64),
    remoteAccess: z.boolean(),
    agents: machineEntry.shape.agents,
    asks: machineEntry.shape.asks,
  }),
  /** Pages of one report share `report`; sessions missing after the last page have ended. */
  report: id,
  last: z.boolean(),
  sessions: z.array(heartbeatSession).max(500),
  /**
   * Who the owner agreed may see these sessions through their space. The Cloud leaves a session out of a space that has
   * anyone else in it. Grouped, because the sessions of one space mostly share one list.
   */
  agreed: z
    .array(z.strictObject({ people: z.array(id).max(1000), sessions: z.array(sessionId).max(500) }))
    .max(500)
    .optional(),
  connections: z.array(connection).max(1000),
});

/** Who may call: a signed-in client, an engine, either, or anybody. An engine token fails on every other route. */
type By = 'client' | 'engine' | 'device' | 'anyone';
const route = <B extends z.ZodType, R extends z.ZodType>(by: By, body: B, result: R) => ({
  by,
  body,
  result,
});

/** JSON routes under `/v2/`. The Library's own are in `library.ts`. */
export const cloudRoutes = {
  'GET health': route('anyone', none, z.strictObject({ ok: z.literal(true) })),
  'GET keys': route('anyone', none, cloudKeys),
  'POST auth/passkey/options': route('anyone', none, webauthnJson),
  'POST auth/passkey/verify': route(
    'anyone',
    z.strictObject({ assertion: webauthnJson }),
    z.strictObject({ person: id }),
  ),
  'POST auth/sign-out': route('client', none, none),
  'POST passkeys/options': route('client', none, webauthnJson),
  'POST passkeys': route('client', z.strictObject({ name, attestation: webauthnJson }), none),
  'DELETE passkeys/:id': route('client', none, none),

  'POST join': route('anyone', engineRequest, joinCode),
  'POST join/poll': route('anyone', z.strictObject({ secret: digest }), joinState),
  /** `from` is where the engine asked from; `same` says the reader's browser shares that address. */
  'GET join/:code': route(
    'client',
    none,
    z.strictObject({
      name,
      system,
      startedAt: time,
      expiresAt: time,
      from: z.strictObject({ address: z.string().max(64), same: z.boolean() }),
    }),
  ),
  'POST join/:code/options': route('client', none, webauthnJson.nullable()),
  'POST join/:code/connect': route('client', assertion, z.strictObject({ machine: id })),
  'POST join/:code/refuse': route('client', none, none),
  /** Desktop keeps the PKCE verifier, so a code seen in the browser is useless elsewhere. */
  'POST desktop/start': route(
    'anyone',
    z.strictObject({
      codeChallenge: digest,
      client: deviceRequest,
      engine: engineRequest.nullable(),
    }),
    z.strictObject({ id, url: z.url().max(2048), expiresAt: time }),
  ),
  'GET desktop/:id': route(
    'client',
    none,
    z.strictObject({ name, system, expiresAt: time, addsMachine: z.boolean() }),
  ),
  'POST desktop/:id/options': route('client', none, webauthnJson.nullable()),
  /** `open` is the conduit:// link; `code` is the same proof to type when the link can't open. */
  'POST desktop/:id/approve': route(
    'client',
    assertion,
    z.strictObject({
      code: z.string().max(64),
      open: z.string().startsWith('conduit://').max(512),
    }),
  ),
  'POST desktop/finish': route(
    'anyone',
    z.strictObject({ id, verifier: digest, code: z.string().max(64) }),
    z.strictObject({ client: compactJws, engine: compactJws.nullable() }),
  ),

  'POST devices': route('client', deviceRequest, z.strictObject({ certificate: compactJws })),
  'POST engine-removals': route('anyone', z.strictObject({ device: id, proof: compactJws }), none),
  'DELETE engine': route('engine', none, none),
  'DELETE devices/:id': route('client', none, none),
  'POST challenges': route('anyone', z.strictObject({ device: id }), challenge),
  'POST devices/:id/certificate': route(
    'anyone',
    z.strictObject({ proof: compactJws }),
    z.strictObject({ certificate: compactJws }),
  ),
  'POST admissions': route('anyone', z.strictObject({ proof: compactJws }), admission),
  'GET peers/:id': route(
    'device',
    none,
    z.strictObject({
      certificate: compactJws,
      epoch: id.nullable(),
      connections: z.array(z.strictObject({ epoch: id, proof: connectionProof })).max(10),
      revoked: z.boolean(),
    }),
  ),

  'GET directory': route('device', none, directory),
  /**
   * Of the machines the reader may open; for a machine, those its agents may use. Asking also has them
   * report their load for the next 15 seconds.
   */
  'GET machines': route('device', none, z.object({ machines: z.array(machineFacts).max(1000) })),
  'PUT machines/:id/icon': route('client', z.strictObject({ icon: machineIcon }), none),
  'PUT engine-capacity': route('engine', machineCapacity, none),
  'POST engine-load': route('engine', machineLoad, z.object({ wanted: z.boolean() })),
  'GET preferences': route('client', none, preferences),
  'PATCH preferences': route('client', preferences.partial(), preferences),
  'GET account': route('client', none, account),
  'PATCH account': route('client', z.strictObject({ name }), account),
  'POST account/delete-options': route('client', none, webauthnJson.nullable()),
  'DELETE account': route('client', assertion, none),

  'PATCH networks/:id': route('client', z.strictObject({ name }), none),
  'DELETE networks/:id': route('client', z.strictObject({ name }), none),
  'GET memberships/suspended': route(
    'client',
    none,
    z.array(
      z.strictObject({
        network: id,
        name,
        owner: id,
        ownerName: name,
        person: id,
        personName: name,
        role: id,
      }),
    ),
  ),
  'POST networks/:id/confirm-members': route(
    'client',
    z.strictObject({ people: z.array(id).min(1).max(1000) }),
    none,
  ),
  'POST networks/:id/leave': route('client', none, none),
  'POST networks/:id/machines': route(
    'client',
    z.strictObject({ machines: z.array(id).max(50) }),
    none,
  ),
  'POST networks/:id/hand-over': route('client', z.strictObject({ to: id }), none),
  'DELETE networks/:id/hand-over': route('client', none, none),
  /** Hand-overs waiting for the reader's answer. */
  'GET hand-overs': route(
    'client',
    none,
    z.array(z.strictObject({ network: id, name, from: id, to: id, at: time })).max(100),
  ),
  'POST networks/:id/hand-over/answer': route(
    'client',
    z.strictObject({ accept: z.boolean() }),
    none,
  ),
  'GET networks/:id/people/:person/effect': route(
    'client',
    none,
    z.strictObject({ machines: z.int().nonnegative(), people: z.int().nonnegative() }),
  ),
  'PATCH networks/:id/people/:person': route(
    'client',
    z.strictObject({ role: id, revision: time.optional() }),
    none,
  ),
  'DELETE networks/:id/people/:person': route('client', none, none),
  'GET networks/:id/roles': route('client', none, z.array(role)),
  'POST networks/:id/roles': route('client', roleDraft, role),
  'PUT networks/:id/roles/:role': route('client', roleDraft.extend({ revision: time }), role),
  'DELETE networks/:id/roles/:role': route(
    'client',
    z.strictObject({ replacement: id.optional() }),
    none,
  ),
  'GET networks/:id/activity': route('client', none, z.array(activityEntry).max(200)),
  'GET networks/:id/invites': route('client', none, z.array(invite)),
  'POST networks/:id/invites': route(
    'client',
    invite.pick({ role: true, email: true, shares: true }).extend({ id: id.optional() }),
    z.strictObject({ invite, url: z.url().max(2048), mailed: z.boolean() }),
  ),
  'POST networks/:id/invites/:invite/link': route(
    'client',
    none,
    z.strictObject({ url: z.url().max(2048) }),
  ),
  'POST networks/:id/invites/:invite/confirm': route(
    'client',
    z.strictObject({ accept: z.boolean() }),
    none,
  ),
  'DELETE networks/:id/invites/:invite': route('client', none, none),
  'GET invites/:token': route('anyone', none, invitePreview),
  'POST invites/:token/answer': route(
    'client',
    z.strictObject({ accept: z.boolean() }),
    z.strictObject({ network: id.nullable(), waiting: z.boolean() }),
  ),

  'GET grants': route('client', none, z.array(grant)),
  'PUT grants': route('client', share.extend({ network: id, to: id }), grant),
  'DELETE grants/:id': route('client', none, none),
  'GET access-requests': route('client', none, z.array(accessRequest)),
  'POST access-requests': route(
    'client',
    z.strictObject({ on: resource, level: level.optional() }),
    accessRequest,
  ),
  'DELETE access-requests/:id': route('client', none, none),
  'POST access-requests/:id/answer': route(
    'client',
    z.strictObject({ level: level.nullable() }),
    none,
  ),

  'POST spaces': route(
    'client',
    z.strictObject({ id: id.optional(), name, network: id }),
    spaceEntry,
  ),
  'PATCH spaces/:id': route('client', z.strictObject({ name }), spaceEntry),
  'DELETE spaces/:id': route('client', none, none),
  'PUT spaces/:id/people': route(
    'client',
    z.strictObject({ people: z.array(id).max(1000) }),
    spaceEntry,
  ),
  'PUT spaces/:id/sessions': route(
    'client',
    z.discriminatedUnion('in', [
      /** `people` is who the owner agreed to. `conflict` when anyone else is in the space by now. */
      sessionAddress.extend({ in: z.literal(true), people: z.array(id).max(1000) }),
      sessionAddress.extend({ in: z.literal(false) }),
    ]),
    none,
  ),
  /**
   * The space of that name in the owner's own network if there is one, otherwise a new one there. `was` is the space the
   * asker's project had: `gone` when its owner deleted that one.
   */
  'POST spaces/adopt': route(
    'engine',
    z.strictObject({ name, was: id.optional() }),
    z.union([z.strictObject({ id }), z.strictObject({ gone: z.literal(true) })]),
  ),

  'POST heartbeat': route('engine', heartbeat, z.strictObject({ snapshot: snapshotJws })),
  'POST engine-activity': route(
    'engine',
    z.strictObject({
      id,
      session: sessionId,
      who: id,
      what: z.enum([
        'control-given',
        'control-ended',
        'session-started',
        'session-kept',
        'session-stopped',
      ]),
    }),
    none,
  ),
  /** The same id again replaces the sealed text, so a sender can seal it to a newer key. */
  'POST mail/batch': route('device', mailBatch, none),
  'POST mail': route('device', sealedMail, none),
  /** What became of this device's own mail. `key_changed` can be sealed again; the rest is over. */
  'GET mail/returned': route(
    'device',
    none,
    z
      .array(
        z.strictObject({
          id,
          to: id,
          why: z.enum(['key_changed', 'expired', 'removed', 'delivered', 'refused']),
        }),
      )
      .max(1000),
  ),
  /** At most 4 MB, in the order in which it first came. */
  'GET mail': route('engine', none, z.array(sealedMail.extend({ from: id })).max(1000)),
  /** The same, for what came after that letter of the asker's own mailbox: letters may stay, and more follow them. */
  'GET mail/after/:id': route('engine', none, z.array(sealedMail.extend({ from: id })).max(1000)),
  'POST mail/ack': route(
    'device',
    z.strictObject({
      ids: z.array(id).max(1000),
      /** Mail that its receiver will not carry out. Its sender hears that, and never why. */
      refused: z.array(id).max(1000).optional(),
    }),
    z.strictObject({ removed: time }),
  ),
} as const;
export type CloudRoute = keyof typeof cloudRoutes;
export type CloudBody<K extends CloudRoute> = z.input<(typeof cloudRoutes)[K]['body']>;
export type CloudAnswer<K extends CloudRoute> = z.output<(typeof cloudRoutes)[K]['result']>;

export type Caller =
  | { kind: 'client'; person: string; device: string | null }
  | { kind: 'engine'; person: string; device: string };

/** Browser pages that answer with a redirect, not JSON. `return` is one of the client's own paths. */
export const cloudPages = [
  'auth/github/start',
  'auth/github/callback',
  'auth/google/start',
  'auth/google/callback',
] as const;
