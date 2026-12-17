import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicWriteFileSync } from '../../src/atomic-write';
import { OWN_DEFAULT_CAPABILITIES, TOMBSTONE_TTL_MS } from '../../src/contracts/link-protocol';
import type { MachineMeta } from '../../src/contracts/machines';
import type {
  GuestSessionAccessRow,
  GuestSessionDirectoryRow,
  GuestSpaceGrant,
} from '../../src/contracts/network-state';
import type { LinkTrust } from '../../src/contracts/remote-principal';
import type { SshEndpoint } from '../../src/contracts/ssh-link';
import {
  type LinkRecord,
  type LinksFile,
  type OwnLinkRecord,
  parseLinksFile,
  serializeLinksFile,
  type Tombstone,
} from '../../src/network/link-file';
import { backUpCorrupt } from './corrupt-file';

export interface LinkStoreIo {
  read(path: string): string | null;
  write(path: string, text: string): void;
  rename(from: string, to: string): void;
}

type LinkPartitionStatus = {
  known: boolean;
  writable: boolean;
  reason?: 'newer' | 'unreadable' | 'corrupt-not-backed-up';
};

export const GUEST_LINK_BACKUP_HINT = 'Check guest-links.json and its corrupt backup.';

export interface LinkStore {
  links(): LinkRecord[];
  /** Null when this trust partition has no authoritative inventory. */
  peerKnown(machineId: string, trust: LinkTrust): boolean | null;
  setGuestDirectory(machineId: string, linkId: string, rows: GuestSessionDirectoryRow[]): boolean;
  /** False after a failed write so the caller can retry on its flush timer. */
  flushGuestDirectories(): boolean;
  setGuestAccess(
    machineId: string,
    shares: GuestSessionAccessRow[],
    spaceGrants: GuestSpaceGrant[],
    guestEffectiveSessionIds: string[],
    unshared: Iterable<string>,
  ): void;
  status(trust: LinkTrust): LinkPartitionStatus;
  get(machineId: string): LinkRecord | null;
  revision(machineId: string): number | null;
  /** A live link first, else an unexpired tombstone, else null. */
  byServerKey(serverKey: string): LinkRecord | { tombstone: Tombstone } | null;
  /** Inserts or replaces by machineId, and clears any tombstone for that machineId. */
  put(r: LinkRecord): void;
  /**
   * Pins an ssh peer. Its identity comes from the hello that crossed the ssh stream, so it has no
   * certificate, no fingerprint and no addresses; the link is always 'own' with default capabilities.
   */
  addSsh(r: {
    machineId: string;
    serverKey: string;
    ownerKey: string | null;
    name: string;
    ssh: SshEndpoint | null;
  }): LinkRecord;
  /**
   * A live link or tombstone already holds this machine id under a different server key. Machine
   * ids are 32 bits, so a second key could be ground to collide; it must not take over the record.
   */
  conflicts(machineId: string, serverKey: string): boolean;
  /**
   * Stores a pinned machine's metadata. Refused (null) for an unknown machine or a tls record, which
   * never carries it. Whole-value: a caller changing one field passes the rest back unchanged.
   */
  setMachine(machineId: string, meta: MachineMeta): LinkRecord | null;
  /** `ssh` may only be set on an ssh record; on a tls record the update is refused (null). */
  update(
    machineId: string,
    patch: Partial<
      Pick<
        OwnLinkRecord,
        'addresses' | 'capabilities' | 'name' | 'ownerTransfer' | 'ssh' | 'controller' | 'machine'
      >
    > & { alertsMuted?: boolean },
  ): LinkRecord | null;
  /** Removes the live record and keeps a tombstone for TOMBSTONE_TTL_MS. */
  revoke(machineId: string, at: number): Tombstone | null;
  /**
   * Deletes the live record and keeps no tombstone, so the peer is not refused by a later add (a
   * forget, not a revoke). False for an unknown machine.
   */
  remove(machineId: string): boolean;
  /** Certificates of every link and unexpired tombstone: the link listener's trusted CAs. */
  trustedCerts(): string[];
}

const isMissing = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && (e as NodeJS.ErrnoException).code === 'ENOENT';

const defaultIo: LinkStoreIo = {
  read(p) {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  },
  write(p, text) {
    // Same owner-only pattern as identity.json: the file holds server keys' pairing state.
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    atomicWriteFileSync(p, text, fs, { mode: 0o600 });
  },
  rename(from, to) {
    fs.renameSync(from, to);
  },
};

const patchedOwn = (
  found: OwnLinkRecord,
  { alertsMuted = found.alertsMuted === true, ...patch }: Parameters<LinkStore['update']>[1],
): OwnLinkRecord => {
  const { alertsMuted: _was, ...rest } = found;
  return { ...rest, ...patch, ...(alertsMuted ? { alertsMuted: true as const } : {}) };
};

const copyLink = (r: LinkRecord): LinkRecord => {
  const addresses = [...r.addresses];
  const capabilities = { ...r.capabilities };
  return r.trust === 'guest'
    ? {
        ...r,
        addresses,
        capabilities,
        shares: r.shares.map((row) => ({ ...row })),
        spaceGrants: r.spaceGrants.map((row) => ({ ...row })),
        guestDirectory: r.guestDirectory.map((row) => ({ ...row })),
        guestShareGeneration: { ...r.guestShareGeneration },
        guestEffectiveSessionIds: [...r.guestEffectiveSessionIds],
      }
    : {
        ...r,
        addresses,
        capabilities,
        ssh: r.ssh && { ...r.ssh },
        machine: r.machine && { ...r.machine, agents: [...r.machine.agents] },
      };
};

const copyTombstone = (t: Tombstone): Tombstone => ({ ...t });

export function openLinkStore(
  file: string,
  opts: {
    now: () => number;
    log: { error(msg: string, data?: Record<string, unknown>): void };
    io?: LinkStoreIo;
  },
): LinkStore {
  const io = opts.io ?? defaultIo;
  const cutoff = () => opts.now() - TOMBSTONE_TTL_MS;
  const isLive = (t: Tombstone) => Date.parse(t.revokedAt) >= cutoff();

  const fileFor = {
    own: { name: file, version: 3 },
    guest: { name: path.join(path.dirname(file), 'guest-links.json'), version: 3 },
  } as const satisfies Record<LinkTrust, { name: string; version: 3 }>;
  const statuses: Record<LinkTrust, LinkPartitionStatus> = {
    own: { writable: true, known: true },
    guest: { writable: true, known: true },
  };
  let state: Pick<LinksFile, 'links' | 'tombstones'> = { links: [], tombstones: [] };
  let nextRevision = 0;
  const revisions = new Map<string, number>();
  const changed = (id: string) => revisions.set(id, ++nextRevision);

  for (const trust of ['own', 'guest'] as const) {
    const { name } = fileFor[trust];
    try {
      const text = io.read(name);
      if (text === null) continue;
      const parsed = parseLinksFile(text, opts.now(), trust);
      if (parsed.kind === 'ok') {
        state.links.push(...parsed.file.links);
        state.tombstones.push(...parsed.file.tombstones);
      } else if (parsed.kind === 'newer') {
        statuses[trust] = { writable: false, known: false, reason: 'newer' };
        opts.log.error(`${path.basename(name)} is from a newer version; running read-only`, {
          file: name,
        });
      } else {
        const backedUp = backUpCorrupt(
          name,
          (file) => io.read(file) !== null,
          io.rename,
          opts.log.error,
        );
        statuses[trust].known = trust === 'guest' && backedUp;
        if (trust === 'guest' && !backedUp)
          statuses.guest = { writable: false, known: false, reason: 'corrupt-not-backed-up' };
      }
    } catch (error) {
      statuses[trust] = { writable: false, known: false, reason: 'unreadable' };
      opts.log.error(`${path.basename(name)} could not be read; running read-only`, {
        file: name,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // A downgrade can add an own record without reading the guest file. On upgrade, the guest
  // identity stays guest and the older build's conflicting record cannot authorize an own link.
  const guestIds = new Set([
    ...state.links.filter((link) => link.trust === 'guest').map((link) => link.machineId),
    ...state.tombstones.filter((tomb) => tomb.trust === 'guest').map((tomb) => tomb.machineId),
  ]);
  state.links = state.links.filter(
    (link) => link.trust === 'guest' || !guestIds.has(link.machineId),
  );
  state.tombstones = state.tombstones.filter(
    (tomb) => tomb.trust === 'guest' || !guestIds.has(tomb.machineId),
  );

  let guestDirectoriesDirty = false;

  const writePartition = (trust: LinkTrust, next: typeof state): void => {
    const { name, version } = fileFor[trust];
    io.write(
      name,
      serializeLinksFile({
        version,
        links: next.links.filter((link) => link.trust === trust),
        tombstones: next.tombstones.filter(
          (tomb) => (tomb.trust ?? 'own') === trust && isLive(tomb),
        ),
      }),
    );
    statuses[trust].known = true;
    if (trust === 'guest') guestDirectoriesDirty = false;
  };

  const requireGuestWritable = (): void => {
    if (!statuses.guest.writable)
      throw new Error(
        statuses.guest.reason === 'corrupt-not-backed-up'
          ? `Guest links are unavailable. ${GUEST_LINK_BACKUP_HINT}`
          : 'Guest links are unavailable',
      );
  };

  const commit = (machineId: string, trust: LinkTrust, next: typeof state): void => {
    if (trust === 'guest') requireGuestWritable();
    if (statuses[trust].writable) {
      next.tombstones = next.tombstones.filter(isLive);
      writePartition(trust, next);
    }
    state = next;
    changed(machineId);
  };

  const putLink = (r: LinkRecord): void => {
    const existing = state.links.find((link) => link.machineId === r.machineId);
    const tomb = state.tombstones.find(
      (tombstone) => tombstone.machineId === r.machineId && isLive(tombstone),
    );
    const previousTrust = existing?.trust ?? (tomb && (tomb.trust ?? 'own'));
    if (previousTrust !== undefined && previousTrust !== r.trust)
      throw new Error('A link cannot change trust');
    commit(r.machineId, r.trust, {
      links: [...state.links.filter((l) => l.machineId !== r.machineId), copyLink(r)],
      tombstones: state.tombstones.filter((t) => t.machineId !== r.machineId),
    });
  };

  return {
    setGuestDirectory(machineId, linkId, rows) {
      const link = state.links.find((record) => record.machineId === machineId);
      if (!statuses.guest.writable || link?.trust !== 'guest' || link.linkId !== linkId)
        return false;
      const previous = link.guestDirectory;
      if (
        rows.length === previous.length &&
        rows.every(({ handle, label, tasks }, i) => {
          const row = previous[i];
          return row.handle === handle && row.label === label && row.tasks === tasks;
        })
      )
        return false;
      link.guestDirectory = rows.map((row) => ({ ...row }));
      guestDirectoriesDirty = true;
      return true;
    },
    flushGuestDirectories() {
      if (!guestDirectoriesDirty) return true;
      if (!statuses.guest.writable) return false;
      try {
        writePartition('guest', state);
        return true;
      } catch (error) {
        opts.log.error('Guest directory could not be persisted', {
          message: String(error),
        });
        return false;
      }
    },
    setGuestAccess(machineId, shares, spaceGrants, guestEffectiveSessionIds, unshared) {
      const link = state.links.find((row) => row.machineId === machineId);
      requireGuestWritable();
      if (link?.trust !== 'guest') throw new Error('Guest links are unavailable');
      const generations = new Map(Object.entries(link.guestShareGeneration));
      for (const sessionId of unshared)
        generations.set(sessionId, (generations.get(sessionId) ?? 0) + 1);
      const guestShareGeneration = Object.fromEntries(generations);
      commit(machineId, 'guest', {
        ...state,
        links: state.links.map((row) =>
          row === link
            ? copyLink({
                ...link,
                shares,
                spaceGrants,
                guestShareGeneration,
                guestEffectiveSessionIds,
              })
            : row,
        ),
      });
    },
    revision: (machineId) =>
      state.links.some((link) => link.machineId === machineId)
        ? (revisions.get(machineId) ?? 0)
        : null,
    status: (trust) => ({ ...statuses[trust] }),
    links: () => state.links.map(copyLink),
    peerKnown(machineId, trust) {
      if (state.links.some((link) => link.machineId === machineId && link.trust === trust))
        return true;
      if (
        state.tombstones.some(
          (tombstone) => tombstone.machineId === machineId && (tombstone.trust ?? 'own') === trust,
        )
      )
        return false;
      return statuses[trust].known ? false : null;
    },
    get: (machineId) => {
      const found = state.links.find((l) => l.machineId === machineId);
      return found ? copyLink(found) : null;
    },
    byServerKey(serverKey) {
      const live = state.links.find((l) => l.serverKey === serverKey);
      if (live) return copyLink(live);
      const tomb = state.tombstones.find((t) => t.serverKey === serverKey && isLive(t));
      return tomb ? { tombstone: copyTombstone(tomb) } : null;
    },
    conflicts(machineId, serverKey) {
      return (
        state.links.some((l) => l.machineId === machineId && l.serverKey !== serverKey) ||
        state.tombstones.some(
          (t) => t.machineId === machineId && t.serverKey !== serverKey && isLive(t),
        )
      );
    },
    put: putLink,
    addSsh(r) {
      const record: LinkRecord = {
        linkId: `l_${randomBytes(8).toString('hex')}`,
        machineId: r.machineId,
        serverKey: r.serverKey,
        ownerKey: r.ownerKey,
        name: r.name,
        trust: 'own',
        addresses: [],
        capabilities: { ...OWN_DEFAULT_CAPABILITIES },
        fingerprint: '',
        createdAt: new Date(opts.now()).toISOString(),
        cert: '',
        ownerTransfer: null,
        transport: 'ssh',
        ssh: r.ssh,
        machine: null,
      };
      putLink(record);
      return copyLink(record);
    },
    setMachine(machineId, meta) {
      const found = state.links.find((l) => l.machineId === machineId);
      if (found?.transport !== 'ssh') return null;
      const next = copyLink({ ...found, machine: meta });
      commit(machineId, found.trust, {
        ...state,
        links: state.links.map((l) => (l.machineId === machineId ? next : l)),
      });
      return copyLink(next);
    },
    update(machineId, patch) {
      const found = state.links.find((l) => l.machineId === machineId);
      if (!found) return null;
      if (
        found.transport !== 'ssh' &&
        (patch.ssh !== undefined || patch.machine !== undefined || patch.controller !== undefined)
      )
        return null;
      if (
        found.trust === 'guest' &&
        (patch.capabilities !== undefined ||
          patch.ownerTransfer !== undefined ||
          patch.alertsMuted !== undefined)
      )
        return null;
      const next =
        found.trust === 'guest'
          ? copyLink({
              ...found,
              addresses: patch.addresses ?? found.addresses,
              name: patch.name ?? found.name,
            })
          : copyLink(patchedOwn(found, patch));
      commit(machineId, found.trust, {
        ...state,
        links: state.links.map((l) => (l.machineId === machineId ? next : l)),
      });
      return copyLink(next);
    },
    // An ssh peer has no certificate to trust; an empty PEM would be a CA the listener can't use.
    trustedCerts: () => [
      ...state.links.filter((l) => l.transport === 'tls').map((l) => l.cert),
      ...state.tombstones
        .filter(isLive)
        .map((t) => t.cert)
        .filter((c) => c !== ''),
    ],
    remove(machineId) {
      const found = state.links.find((l) => l.machineId === machineId);
      if (!found) return false;
      commit(machineId, found.trust, {
        ...state,
        links: state.links.filter((l) => l.machineId !== machineId),
      });
      return true;
    },
    revoke(machineId, at) {
      const found = state.links.find((l) => l.machineId === machineId);
      if (!found) return null;
      const tombstone: Tombstone = {
        linkId: found.linkId,
        ...(found.trust === 'guest' ? { trust: 'guest' as const } : {}),
        machineId,
        serverKey: found.serverKey,
        revokedAt: new Date(at).toISOString(),
        cert: found.cert,
      };
      commit(machineId, found.trust, {
        links: state.links.filter((l) => l.machineId !== machineId),
        tombstones: [...state.tombstones.filter((t) => t.machineId !== machineId), tombstone],
      });
      return copyTombstone(tombstone);
    },
  };
}
