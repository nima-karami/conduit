import type { DatabaseSync } from 'node:sqlite';
import type { Permission, Role } from '@conduit/protocol/network/access';
import type { ActivityEntry, Caller } from '@conduit/protocol/network/cloud-api';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import type { NetworkResult } from '@conduit/protocol/network/result';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/** One part of the Cloud. `main.ts` runs the migrations in order, registers the routes and calls `tick`. */
export interface CloudModule {
  migrations: { name: string; sql: string }[];
  register(app: FastifyInstance): void;
  tick?(now: number): void;
  close(): Promise<void>;
}

export type Lifecycle =
  | { t: 'person-removed'; person: string; network: string }
  | { t: 'network-deleted'; network: string }
  | { t: 'space-deleted'; space: string; network: string };

export type PasskeyPurpose = {
  action: 'sign-in' | 'connect-machine' | 'library-approve' | 'library-erase' | 'delete-account';
  network: string | null;
  /** What exactly is being approved: a change id and base, a path, a join code. */
  target: string;
  digest: string | null;
};

/** What the identity, people and directory modules offer the others. */
export interface CloudContext {
  db: DatabaseSync;
  /** The Library's folder of bare repositories. The backup in `operations/` covers it. */
  libraryRoot: string;
  clock(): number;
  authenticate(request: FastifyRequest): NetworkResult<Caller>;
  notify(device: string, event: NetworkEvent): void;
  devicesOf(person: string): string[];
  record(network: string, entry: Omit<ActivityEntry, 'id' | 'at'>): void;
  roleOf(person: string, network: string): Role | null;
  permit(person: string, network: string, permission: Permission): boolean;
  ownerOf(network: string): string | null;
  members(network: string): string[];
  spaceMembers(space: string): string[];
  spaceNetwork(space: string): string | null;
  hasPasskey(person: string): boolean;
  passkeyOptions(person: string, purpose: PasskeyPurpose): Promise<Record<string, unknown>>;
  /** True once for each set of options, and only for the same person and purpose. */
  verifyPasskey(
    person: string,
    purpose: PasskeyPurpose,
    assertion: Record<string, unknown>,
  ): Promise<NetworkResult<void>>;
  /** Runs inside the transaction that makes the change, so a listener's writes stand or fall with it. */
  onLifecycle(listener: (event: Lifecycle) => void): void;
}
