import * as z from '@conduit/protocol/zod-mini';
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
const assertion = z.strictObject({ assertion: z.optional(webauthnJson) });

export const deviceEntry = z.strictObject({
  id,
  kind: deviceKind,
  name,
  system: z.nullable(system),
  lastSeen: time,
  current: z.boolean(),
});
export const account = z.strictObject({
  id,
  name,
  email: z.email().check(z.maxLength(320)),
  picture: z.optional(z.url().check(z.maxLength(2048))),
  providers: z.array(z.enum(['github', 'google'])).check(z.maxLength(2)),
  passkeys: z
    .array(z.strictObject({ id: z.string().check(z.maxLength(1024)), name, addedAt: time }))
    .check(z.maxLength(50)),
  devices: z.array(deviceEntry).check(z.maxLength(50)),
  /** Networks that must be handed over or deleted before this account can be. */
  owned: z.array(z.strictObject({ id, name, members: time })).check(z.maxLength(100)),
});
export type Account = z.infer<typeof account>;

const share = z.strictObject({ on: resource, level, agentsToo: z.boolean() });
export const invite = z.strictObject({
  id,
  role: id,
  email: z.nullable(z.email().check(z.maxLength(320))),
  shares: z.array(share).check(z.maxLength(100)),
  expiresAt: time,
  state: z.enum(['pending', 'confirm']),
  /** Who used a copied link that includes Control and now waits for the inviter. */
  waiting: z.nullable(z.strictObject({ id, name, email: z.email().check(z.maxLength(320)) })),
});
/** Typed facts only. There is no free text, so content can't be recorded by mistake. */
export const activityEntry = z.strictObject({
  id,
  at: time,
  who: z.nullable(id),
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
  person: z.optional(id),
  on: z.optional(resource),
  level: z.optional(level),
  role: z.optional(id),
});
export type ActivityEntry = z.infer<typeof activityEntry>;
export const accessRequest = z.strictObject({
  id,
  from: id,
  on: resource,
  at: time,
  level: z.optional(level),
});

const heartbeatSession = z.extend(
  z.omit(sessionEntry, { machine: true, access: true, agents: true, machineName: true }),
  {
    session: sessionId,
    /** The Cloud filters these people out before sending the row to clients. */
    refused: z.optional(z.array(id).check(z.maxLength(1000))),
  },
);
export const heartbeat = z.strictObject({
  machine: z.strictObject({
    name,
    form: z.enum(['full', 'lite']),
    version: z.string().check(z.maxLength(64)),
    remoteAccess: z.boolean(),
    agents: machineEntry.shape.agents,
    asks: machineEntry.shape.asks,
  }),
  /** Pages of one report share `report`; sessions missing after the last page have ended. */
  report: id,
  last: z.boolean(),
  sessions: z.array(heartbeatSession).check(z.maxLength(500)),
  /**
   * Who the owner agreed may see these sessions through their space. The Cloud leaves a session out of a space that has
   * anyone else in it. Grouped, because the sessions of one space mostly share one list.
   */
  agreed: z.optional(
    z
      .array(
        z.strictObject({
          people: z.array(id).check(z.maxLength(1000)),
          sessions: z.array(sessionId).check(z.maxLength(500)),
        }),
      )
      .check(z.maxLength(500)),
  ),
  connections: z.array(connection).check(z.maxLength(1000)),
});

/** Who may call: a signed-in client, an engine, either, or anybody. An engine token fails on every other route. */
type By = 'client' | 'engine' | 'device' | 'anyone';
const route = <B extends z.ZodMiniType, R extends z.ZodMiniType>(by: By, body: B, result: R) => ({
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
      from: z.strictObject({ address: z.string().check(z.maxLength(64)), same: z.boolean() }),
    }),
  ),
  'POST join/:code/options': route('client', none, z.nullable(webauthnJson)),
  'POST join/:code/connect': route('client', assertion, z.strictObject({ machine: id })),
  'POST join/:code/refuse': route('client', none, none),
  /** Desktop keeps the PKCE verifier, so a code seen in the browser is useless elsewhere. */
  'POST desktop/start': route(
    'anyone',
    z.strictObject({
      codeChallenge: digest,
      client: deviceRequest,
      engine: z.nullable(engineRequest),
    }),
    z.strictObject({ id, url: z.url().check(z.maxLength(2048)), expiresAt: time }),
  ),
  'GET desktop/:id': route(
    'client',
    none,
    z.strictObject({ name, system, expiresAt: time, addsMachine: z.boolean() }),
  ),
  'POST desktop/:id/options': route('client', none, z.nullable(webauthnJson)),
  /** `open` is the conduit:// link; `code` is the same proof to type when the link can't open. */
  'POST desktop/:id/approve': route(
    'client',
    assertion,
    z.strictObject({
      code: z.string().check(z.maxLength(64)),
      open: z.string().check(z.startsWith('conduit://'), z.maxLength(512)),
    }),
  ),
  'POST desktop/finish': route(
    'anyone',
    z.strictObject({ id, verifier: digest, code: z.string().check(z.maxLength(64)) }),
    z.strictObject({ client: compactJws, engine: z.nullable(compactJws) }),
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
      epoch: z.nullable(id),
      connections: z
        .array(z.strictObject({ epoch: id, proof: connectionProof }))
        .check(z.maxLength(10)),
      revoked: z.boolean(),
    }),
  ),

  'GET directory': route('device', none, directory),
  /**
   * Of the machines the reader may open; for a machine, those its agents may use. Asking also has them
   * report their load for the next 15 seconds.
   */
  'GET machines': route(
    'device',
    none,
    z.object({ machines: z.array(machineFacts).check(z.maxLength(1000)) }),
  ),
  'PUT machines/:id/icon': route('client', z.strictObject({ icon: machineIcon }), none),
  'PUT engine-capacity': route('engine', machineCapacity, none),
  'POST engine-load': route('engine', machineLoad, z.object({ wanted: z.boolean() })),
  'GET preferences': route('client', none, preferences),
  'PATCH preferences': route('client', z.partial(preferences), preferences),
  'GET account': route('client', none, account),
  'PATCH account': route('client', z.strictObject({ name }), account),
  'POST account/delete-options': route('client', none, z.nullable(webauthnJson)),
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
    z.strictObject({ people: z.array(id).check(z.minLength(1), z.maxLength(1000)) }),
    none,
  ),
  'POST networks/:id/leave': route('client', none, none),
  'POST networks/:id/machines': route(
    'client',
    z.strictObject({ machines: z.array(id).check(z.maxLength(50)) }),
    none,
  ),
  'POST networks/:id/hand-over': route('client', z.strictObject({ to: id }), none),
  'DELETE networks/:id/hand-over': route('client', none, none),
  /** Hand-overs waiting for the reader's answer. */
  'GET hand-overs': route(
    'client',
    none,
    z
      .array(z.strictObject({ network: id, name, from: id, to: id, at: time }))
      .check(z.maxLength(100)),
  ),
  'POST networks/:id/hand-over/answer': route(
    'client',
    z.strictObject({ accept: z.boolean() }),
    none,
  ),
  'GET networks/:id/people/:person/effect': route(
    'client',
    none,
    z.strictObject({
      machines: z.int().check(z.nonnegative()),
      people: z.int().check(z.nonnegative()),
    }),
  ),
  'PATCH networks/:id/people/:person': route(
    'client',
    z.strictObject({ role: id, revision: z.optional(time) }),
    none,
  ),
  'DELETE networks/:id/people/:person': route('client', none, none),
  'GET networks/:id/roles': route('client', none, z.array(role)),
  'POST networks/:id/roles': route('client', roleDraft, role),
  'PUT networks/:id/roles/:role': route('client', z.extend(roleDraft, { revision: time }), role),
  'DELETE networks/:id/roles/:role': route(
    'client',
    z.strictObject({ replacement: z.optional(id) }),
    none,
  ),
  'GET networks/:id/activity': route(
    'client',
    none,
    z.array(activityEntry).check(z.maxLength(200)),
  ),
  'GET networks/:id/invites': route('client', none, z.array(invite)),
  'POST networks/:id/invites': route(
    'client',
    z.extend(z.pick(invite, { role: true, email: true, shares: true }), { id: z.optional(id) }),
    z.strictObject({ invite, url: z.url().check(z.maxLength(2048)), mailed: z.boolean() }),
  ),
  'POST networks/:id/invites/:invite/link': route(
    'client',
    none,
    z.strictObject({ url: z.url().check(z.maxLength(2048)) }),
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
    z.strictObject({ network: z.nullable(id), waiting: z.boolean() }),
  ),

  'GET grants': route('client', none, z.array(grant)),
  'PUT grants': route('client', z.extend(share, { network: id, to: id }), grant),
  'DELETE grants/:id': route('client', none, none),
  'GET access-requests': route('client', none, z.array(accessRequest)),
  'POST access-requests': route(
    'client',
    z.strictObject({ on: resource, level: z.optional(level) }),
    accessRequest,
  ),
  'DELETE access-requests/:id': route('client', none, none),
  'POST access-requests/:id/answer': route(
    'client',
    z.strictObject({ level: z.nullable(level) }),
    none,
  ),

  'POST spaces': route(
    'client',
    z.strictObject({ id: z.optional(id), name, network: id }),
    spaceEntry,
  ),
  'PATCH spaces/:id': route('client', z.strictObject({ name }), spaceEntry),
  'DELETE spaces/:id': route('client', none, none),
  'PUT spaces/:id/people': route(
    'client',
    z.strictObject({ people: z.array(id).check(z.maxLength(1000)) }),
    spaceEntry,
  ),
  'PUT spaces/:id/sessions': route(
    'client',
    z.discriminatedUnion('in', [
      /** `people` is who the owner agreed to. `conflict` when anyone else is in the space by now. */
      z.extend(sessionAddress, {
        in: z.literal(true),
        people: z.array(id).check(z.maxLength(1000)),
      }),
      z.extend(sessionAddress, { in: z.literal(false) }),
    ]),
    none,
  ),
  /**
   * The space of that name in the owner's own network if there is one, otherwise a new one there. `was` is the space the
   * asker's project had: `gone` when its owner deleted that one.
   */
  'POST spaces/adopt': route(
    'engine',
    z.strictObject({ name, was: z.optional(id) }),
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
      .check(z.maxLength(1000)),
  ),
  /** At most 4 MB, in the order in which it first came. */
  'GET mail': route(
    'engine',
    none,
    z.array(z.extend(sealedMail, { from: id })).check(z.maxLength(1000)),
  ),
  /** The same, for what came after that letter of the asker's own mailbox: letters may stay, and more follow them. */
  'GET mail/after/:id': route(
    'engine',
    none,
    z.array(z.extend(sealedMail, { from: id })).check(z.maxLength(1000)),
  ),
  'POST mail/ack': route(
    'device',
    z.strictObject({
      ids: z.array(id).check(z.maxLength(1000)),
      /** Mail that its receiver will not carry out. Its sender hears that, and never why. */
      refused: z.optional(z.array(id).check(z.maxLength(1000))),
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
