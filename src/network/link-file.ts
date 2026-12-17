import {
  GUEST_CAPABILITIES,
  GUEST_LABEL_MAX,
  parseLinkFrame,
  TOMBSTONE_TTL_MS,
} from '../contracts/link-protocol';
import type { MachineMeta } from '../contracts/machines';
import type {
  GuestSessionAccessRow,
  GuestSessionDirectoryRow,
  GuestSpaceGrant,
} from '../contracts/network-state';
import type { Capabilities, LinkTrust } from '../contracts/remote-principal';
import { judgePersistedVersion, SERVER_FILE_VERSION } from '../contracts/session-identity';
import type { SshEndpoint } from '../contracts/ssh-link';

import { printableName } from './addresses';
import {
  GUEST_EFFECTIVE_SESSION_MAX,
  GUEST_SESSION_FILE_MAX,
  GUEST_SPACE_GRANT_MAX,
} from './guest-access';
import { machinePlatformOf } from './machine-platform';

interface LinkRecordBase {
  linkId: string;
  machineId: string;
  serverKey: string;
  name: string;
  addresses: string[];
  capabilities: Capabilities;
  fingerprint: string;
  createdAt: string;
  cert: string;
}

export interface OwnLinkRecord extends LinkRecordBase {
  trust: 'own';
  ownerKey: string | null;
  ownerTransfer: 'send' | 'receive' | null;
  transport: 'tls' | 'ssh';
  ssh: SshEndpoint | null;
  machine: MachineMeta | null;
  /** Stored only when true, so an older links file reads as not muted. */
  alertsMuted?: true;
  controller?: true;
}

export interface GuestLinkRecord extends LinkRecordBase {
  trust: 'guest';
  ownerKey: null;
  ownerTransfer: null;
  transport: 'tls';
  ssh: null;
  machine: null;
  /** The inviter listens while the joiner dials. */
  guestRole: 'opener' | 'joiner';
  shares: GuestSessionAccessRow[];
  spaceGrants: GuestSpaceGrant[];
  guestDirectory: GuestSessionDirectoryRow[];
  guestShareGeneration: Record<string, number>;
  guestEffectiveSessionIds: string[];
}

export type LinkRecord = OwnLinkRecord | GuestLinkRecord;

export function ownLinkCapabilities(record: LinkRecord): Capabilities {
  const current = record.capabilities;
  if (record.trust === 'guest' || (current.messaging && current.monitor)) return current;
  return { ...current, messaging: true, monitor: true };
}

/** This peer dialed us. Older controller records have no endpoint. */
export const isController = (r: LinkRecord): boolean =>
  r.trust === 'own' && r.transport === 'ssh' && (r.controller === true || r.ssh === null);

export interface Tombstone {
  trust?: 'guest';
  linkId: string;
  machineId: string;
  serverKey: string;
  revokedAt: string;
  /** Kept so the revoked peer's next handshake still verifies, and it hears it was revoked. */
  cert: string;
}

export interface LinksFile {
  version: 3;
  links: LinkRecord[];
  tombstones: Tombstone[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isMachineId = (v: unknown): v is string => isStr(v) && /^m-[0-9a-f]{8}$/.test(v);
const isIsoTime = (v: unknown): v is string => isStr(v) && !Number.isNaN(Date.parse(v));
const isNonEmptyStr = (v: unknown): v is string => isStr(v) && v.length > 0;

const isSshEndpoint = (v: unknown): v is SshEndpoint =>
  isObj(v) &&
  isNonEmptyStr(v.target) &&
  isNonEmptyStr(v.node) &&
  isNonEmptyStr(v.mainJs) &&
  isNonEmptyStr(v.userData);

const stringsOf = (v: unknown): string[] | null => {
  if (!Array.isArray(v) || !v.every(isStr)) return null;
  return v;
};

/** Machine metadata as bootstrap writes it; any other shape is not a record we wrote. */
const parseMachine = (v: unknown): MachineMeta | undefined => {
  if (!isObj(v)) return undefined;
  const agents = stringsOf(v.agents);
  const platform = machinePlatformOf(v.os, v.arch);
  if (
    platform === null ||
    !isStr(v.version) ||
    (v.mode !== 'full' && v.mode !== 'light') ||
    agents === null ||
    !isBool(v.enabled) ||
    (v.survivesLogout !== null && !isBool(v.survivesLogout))
  )
    return undefined;
  return {
    os: platform.os,
    arch: platform.arch,
    version: v.version,
    mode: v.mode,
    agents,
    enabled: v.enabled,
    survivesLogout: v.survivesLogout,
  };
};

const isCapabilities = (v: unknown): v is Capabilities =>
  isObj(v) && isBool(v.messaging) && isBool(v.monitor) && isBool(v.drive);

const stringList = (v: unknown): string[] | null => {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const item of v) {
    if (!isStr(item)) return null;
    out.push(item);
  }
  return out;
};

/**
 * One stored link, read field by field: each value is checked where it is taken, so the record is
 * built from proven types and needs no cast. A missing transport is a tls link (version 1 files).
 */
const parseLink = (v: Obj, trust: LinkTrust, legacyGuest: boolean): LinkRecord | null => {
  const addresses = stringList(v.addresses);
  if (
    addresses === null ||
    !isStr(v.linkId) ||
    !isMachineId(v.machineId) ||
    !isStr(v.serverKey) ||
    !isStr(v.name) ||
    v.trust !== trust ||
    !isCapabilities(v.capabilities) ||
    !isStr(v.fingerprint) ||
    !isStr(v.createdAt) ||
    !isStr(v.cert)
  )
    return null;
  const common = {
    linkId: v.linkId,
    machineId: v.machineId,
    serverKey: v.serverKey,
    name: v.name,
    addresses,
    capabilities: v.capabilities,
    fingerprint: v.fingerprint,
    createdAt: v.createdAt,
    cert: v.cert,
  };

  if (trust === 'guest') {
    const { guestRole, guestShareGeneration } = v;
    const shares = parseGuestShares(v.shares, common.linkId, legacyGuest);
    const spaceGrants = legacyGuest
      ? v.spaceGrants === undefined
        ? []
        : null
      : parseSpaceGrants(v.spaceGrants);
    const effectiveIds = legacyGuest
      ? shares
          ?.filter(({ level }) => level === 'message' || level === 'tasks')
          .map(({ sessionId }) => sessionId)
      : stringList(v.guestEffectiveSessionIds);
    const directory = parseLinkFrame({ t: 'guest.directory', sessions: v.guestDirectory });
    if (
      v.transport !== 'tls' ||
      v.ownerKey !== null ||
      v.ownerTransfer !== null ||
      v.ssh !== null ||
      v.machine !== null ||
      (guestRole !== 'opener' && guestRole !== 'joiner') ||
      shares === null ||
      spaceGrants === null ||
      !effectiveIds ||
      effectiveIds.length > GUEST_EFFECTIVE_SESSION_MAX ||
      effectiveIds.some((id) => id.length === 0) ||
      new Set(effectiveIds).size !== effectiveIds.length ||
      directory?.t !== 'guest.directory' ||
      !isGuestShareGeneration(guestShareGeneration)
    )
      return null;
    return {
      ...common,
      trust,
      transport: 'tls',
      ownerKey: null,
      ownerTransfer: null,
      ssh: null,
      machine: null,
      capabilities: { ...GUEST_CAPABILITIES },
      guestRole,
      shares,
      spaceGrants,
      guestDirectory: directory.sessions,
      guestShareGeneration,
      guestEffectiveSessionIds: effectiveIds,
    };
  }

  const transport =
    v.transport === 'ssh'
      ? 'ssh'
      : v.transport === undefined || v.transport === 'tls'
        ? 'tls'
        : null;
  if (transport === null) return null;
  const ssh = v.ssh == null ? null : isSshEndpoint(v.ssh) ? v.ssh : undefined;
  const machine = v.machine == null ? null : parseMachine(v.machine);
  if (
    ssh === undefined ||
    machine === undefined ||
    (transport === 'tls' && (ssh !== null || machine !== null))
  )
    return null;
  const ownerKey = v.ownerKey;
  if (!isStr(ownerKey) && !(transport === 'ssh' && ownerKey === null)) return null;
  const ownerTransfer = v.ownerTransfer;
  if (ownerTransfer !== 'send' && ownerTransfer !== 'receive' && ownerTransfer !== null)
    return null;
  return {
    ...common,
    trust,
    transport,
    ownerKey,
    ownerTransfer,
    ssh,
    machine,
    ...(v.alertsMuted === true ? { alertsMuted: true as const } : {}),
    ...(transport === 'ssh' && v.controller === true ? { controller: true as const } : {}),
  };
};

function isGuestShareGeneration(value: unknown): value is Record<string, number> {
  return (
    isObj(value) &&
    Object.values(value).every(
      (generation) =>
        typeof generation === 'number' && Number.isSafeInteger(generation) && generation >= 0,
    )
  );
}

function exactKeys(row: Obj, keys: readonly string[]): boolean {
  return Object.keys(row).length === keys.length && keys.every((key) => Object.hasOwn(row, key));
}

function parseGuestShares(
  raw: unknown,
  linkId: string,
  legacy: boolean,
): GuestSessionAccessRow[] | null {
  if (!Array.isArray(raw) || raw.length > GUEST_SESSION_FILE_MAX) return null;
  const rows = new Map<string, GuestSessionAccessRow>();
  for (const item of raw) {
    if (!isObj(item) || !isNonEmptyStr(item.sessionId) || rows.has(item.sessionId)) return null;
    const { sessionId, label, level } = item;
    if (legacy) {
      if (
        !exactKeys(item, ['linkId', 'sessionId', 'label', 'tasks', 'createdAt']) ||
        item.linkId !== linkId ||
        !isStr(label) ||
        !printableName(label, GUEST_LABEL_MAX) ||
        !isBool(item.tasks) ||
        !isIsoTime(item.createdAt)
      )
        return null;
      rows.set(sessionId, { sessionId, label, level: item.tasks ? 'tasks' : 'message' });
    } else {
      if (
        !exactKeys(item, ['sessionId', 'level', 'label']) ||
        (level !== 'inherit' && level !== 'none' && level !== 'message' && level !== 'tasks') ||
        !(label === null || (isStr(label) && printableName(label, GUEST_LABEL_MAX))) ||
        (level === 'inherit' && label === null)
      )
        return null;
      rows.set(sessionId, { sessionId, level, label });
    }
  }
  return [...rows.values()];
}

function parseSpaceGrants(raw: unknown): GuestSpaceGrant[] | null {
  if (!Array.isArray(raw) || raw.length > GUEST_SPACE_GRANT_MAX) return null;
  const grants = new Map<string, GuestSpaceGrant>();
  for (const item of raw) {
    if (
      !isObj(item) ||
      !exactKeys(item, ['spaceId', 'tasks', 'createdAt']) ||
      !isNonEmptyStr(item.spaceId) ||
      !isBool(item.tasks) ||
      !isIsoTime(item.createdAt) ||
      grants.has(item.spaceId)
    )
      return null;
    grants.set(item.spaceId, {
      spaceId: item.spaceId,
      tasks: item.tasks,
      createdAt: item.createdAt,
    });
  }
  return [...grants.values()];
}

const isTombstone = (v: unknown): v is Tombstone =>
  isObj(v) &&
  isStr(v.linkId) &&
  isMachineId(v.machineId) &&
  isStr(v.serverKey) &&
  isIsoTime(v.revokedAt) &&
  isStr(v.cert) &&
  (v.trust === undefined || v.trust === 'guest');

export function parseLinksFile(
  text: string,
  now: number,
  trust: LinkTrust,
): { kind: 'ok'; file: LinksFile } | { kind: 'newer' } | { kind: 'corrupt' } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: 'corrupt' };
  }
  if (!isObj(raw)) return { kind: 'corrupt' };
  const filename = trust === 'guest' ? 'network/guest-links.json' : 'network/links.json';
  const verdict = judgePersistedVersion(filename, raw.version);
  if (verdict === 'newer') return { kind: 'newer' };
  if (verdict === 'invalid' || (trust === 'guest' && raw.version !== 2 && raw.version !== 3))
    return { kind: 'corrupt' };
  if (!Array.isArray(raw.links)) return { kind: 'corrupt' };
  if (!Array.isArray(raw.tombstones) || !raw.tombstones.every(isTombstone)) {
    return { kind: 'corrupt' };
  }
  // see docs/plans/2026-11-14-conduit-network-machinery.plan.md, Slice 1 T1.2
  const cutoff = now - TOMBSTONE_TTL_MS;
  if (raw.tombstones.some((t) => (t.trust ?? 'own') !== trust)) return { kind: 'corrupt' };
  const tombstones = raw.tombstones.filter((t) => Date.parse(t.revokedAt) >= cutoff);
  const links: LinkRecord[] = [];
  for (const item of raw.links) {
    const link = isObj(item) ? parseLink(item, trust, raw.version === 2) : null;
    if (link === null) return { kind: 'corrupt' };
    links.push(link);
  }
  return {
    kind: 'ok',
    file: { version: 3, links, tombstones },
  };
}

export function serializeLinksFile(f: LinksFile): string {
  for (const link of f.links) {
    if (link.trust !== 'guest') continue;
    if (link.shares.length > GUEST_SESSION_FILE_MAX)
      throw new Error(`Guest links can store up to ${GUEST_SESSION_FILE_MAX} session access rows`);
    if (link.guestEffectiveSessionIds.length > GUEST_EFFECTIVE_SESSION_MAX)
      throw new Error('Guest effective access exceeds the saved session limit');
  }
  // Older readers must preserve Mac records instead of treating the file as corrupt.
  const version = f.links.some((link) => link.machine?.os === 'macos')
    ? SERVER_FILE_VERSION['network/links.json']
    : f.version;
  return `${JSON.stringify({ ...f, version })}\n`;
}
