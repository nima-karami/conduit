import * as z from '@conduit/protocol/zod-mini';
import type { NetworkResult } from './result';
import { id, name, sessionId, time } from './result';

export const level = z.enum(['view', 'control', 'control-start']);
export type Level = z.infer<typeof level>;
export const permission = z.enum([
  'people.see-all',
  'machines.bring',
  'library.propose',
  'library.approve',
  'people.manage',
  'roles.manage',
  'library.collections',
  'activity.see',
  'network.manage',
]);
export type Permission = z.infer<typeof permission>;
export const role = z.strictObject({
  id,
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(40)),
  builtIn: z.boolean(),
  permissions: z.array(permission).check(z.maxLength(permission.options.length)),
  maxLevel: level,
  revision: time,
});
export type Role = z.infer<typeof role>;
/** Only a network's owner may rename, hand over or delete it, or erase Library history. No role can carry that. */
const grantable = z.enum(permission.options.filter((value) => value !== 'network.manage'));
export const roleDraft = z.extend(z.omit(role, { id: true, builtIn: true, revision: true }), {
  permissions: z.array(grantable).check(z.maxLength(grantable.options.length)),
});

export const resource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session'), machine: id, session: sessionId }),
  z.strictObject({ kind: z.literal('space'), id }),
  z.strictObject({ kind: z.literal('machine'), id }),
]);
export type Resource = z.infer<typeof resource>;
export const grant = z
  .strictObject({
    id,
    network: id,
    to: id,
    on: resource,
    level,
    agentsToo: z.boolean(),
    by: id,
    at: time,
  })
  .check(
    z.refine((g) => g.on.kind !== 'space' || g.level === 'view', 'a space gives View only'),
    z.refine(
      (g) => g.on.kind === 'machine' || g.level !== 'control-start',
      'starting agents needs a machine',
    ),
  );
export type Grant = z.infer<typeof grant>;

/** `person` is always the person in the verified certificate; an engine can only speak for its owner. */
export type Principal =
  | { person: string; device: string; via: 'client' }
  | { person: string; device: string; via: 'agent'; session: string };
export type RemoteAction =
  | 'list'
  | 'view'
  | 'files.read'
  | 'files.write'
  | 'git.write'
  | 'type'
  | 'answer'
  | 'stop'
  | 'session.edit'
  | 'session.start'
  | 'folders.browse'
  | 'machine.settings'
  | 'message'
  | 'task.report'
  | 'task.cancel'
  | 'localhost';

export const SNAPSHOT_TYPE = 'conduit-access+jws';
export const SNAPSHOT_LIFETIME_MS = 60_000;
/** Payload of the JWS the Cloud signs for one engine. The engine ages it from receipt on its own clock. */
export const accessSnapshot = z.strictObject({
  iss: z.url().check(z.maxLength(2048)),
  engine: id,
  owner: id,
  revision: time,
  grants: z.array(grant).check(z.maxLength(5000)),
  spaces: z
    .array(
      z.strictObject({
        id,
        people: z.array(id).check(z.maxLength(1000)),
        sessions: z.array(sessionId).check(z.maxLength(2000)),
      }),
    )
    .check(z.maxLength(1000)),
  ownDevices: z.array(id).check(z.maxLength(50)),
  // An engine can notice a departure even if another shared network leaves a grant in place.
  // An omitted list proves nothing about membership.
  ownerMembers: z.optional(
    z.strictObject({ network: id, people: z.array(id).check(z.maxLength(1000)) }),
  ),
  revokedDevices: z.array(id).check(z.maxLength(5000)),
  issuedAt: time,
});
export type AccessSnapshot = z.infer<typeof accessSnapshot>;

export type AccessDecision =
  | { ok: true; files: 'owner' | 'filtered' }
  | { ok: false; error: 'no_access' | 'stale' | 'remote_off' };
export interface AccessCheck {
  decide(who: Principal, action: RemoteAction, on: Resource): AccessDecision;
  /** Refuses a bad signature, another engine's snapshot and a lower revision. */
  apply(snapshot: string): Promise<NetworkResult<void>>;
  /** Any change of access: every open stream asks `decide` again. */
  onChanged(listener: () => void): () => void;
}

export const invitePreview = z.strictObject({
  network: name,
  by: z.strictObject({ name, picture: z.optional(z.url().check(z.maxLength(2048))) }),
  role: z.string().check(z.maxLength(40)),
  shares: z.array(z.strictObject({ name, kind: z.enum(['session', 'space', 'machine']), level })),
  expiresAt: time,
});
