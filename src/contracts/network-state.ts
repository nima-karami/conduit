import type { Capabilities, LinkFeature, LinkState, MonitorSnapshot } from './link-protocol';
import type { MachineView } from './machines';
import type { LinkTrust } from './remote-principal';

export type PairingViewState =
  | 'showing-code'
  | 'connecting'
  | 'confirm'
  | 'waiting-peer'
  | 'done'
  | 'expired'
  | 'used'
  | 'wrong-code'
  | 'mismatch'
  | 'declined'
  | 'unreachable'
  | 'different-owner'
  | 'already-linked'
  | 'peer-already-linked'
  | 'guest-store-unavailable'
  | 'peer-guest-store-unavailable'
  | 'wrong-trust'
  | 'trust-conflict'
  | 'incompatible'
  | 'failed'
  | 'cancelled';

/** Both endpoints are included because ephemeral ports need not be adjacent. */
export interface InviteAddress {
  linkAddress: string;
  pairingAddress: string;
}

export interface NetworkPairingView {
  pairingId: string;
  /** Unknown to the joiner until it receives the inviter's authenticated transcript. */
  trust?: LinkTrust | null;
  role: 'opener' | 'joiner';
  state: PairingViewState;
  code: [string, string, string] | null;
  inviteAddresses?: InviteAddress[];
  expiresAt: string | null;
  fingerprint: string | null;
  fingerprintWords?: [string, string, string] | null;
  peerName: string | null;
  peerMachineId: string | null;
}

export type GuestAccessLevel = 'none' | 'message' | 'tasks';
export type GuestSessionLevel = GuestAccessLevel | 'inherit';

export interface GuestSessionAccessRow {
  sessionId: string;
  level: GuestSessionLevel;
  label: string | null;
}

export interface GuestSpaceGrant {
  spaceId: string;
  tasks: boolean;
  createdAt: string;
}

export interface GuestAccessView {
  sessionRows: GuestSessionAccessRow[];
  spaceGrants: GuestSpaceGrant[];
  effectiveLevels: Record<string, GuestAccessLevel>;
  guestAttachmentsBlockedAtHome: Record<string, boolean>;
}

/** The local owner's durable grant of messaging access to a specific guest. */
export interface GuestShareView {
  linkId: string;
  sessionId: string;
  label: string;
  tasks: boolean;
  createdAt: string;
}

/** The only session metadata a guest may see. */
export interface GuestSessionDirectoryRow {
  handle: string;
  label: string;
  tasks: boolean;
}

/** The person row is named locally and is synthesized from the paired peer. */
export type GuestDirectoryRow =
  | GuestSessionDirectoryRow
  | { handle: 'you'; label: string; kind: 'person' };

/** The receiver derives this origin from the link and local sharing rules. */
export interface GuestMessageOrigin {
  trust: 'guest';
  peerName: string;
  sender: 'agent' | 'person';
}

/** One linked machine as C2 reports it (link.list, network.changed). */
export interface NetworkLinkViewBase {
  machineId: string;
  editToken: string;
  name: string;
  /** The stable identifier used by guest share and removal requests. */
  linkId: string;
  /** How the link reaches the peer: TLS over the link port, or an ssh child's stdio. */
  transport: 'tls' | 'ssh';
  state: LinkState;
  since: string;
  /** Set once a revoke happened this run: 'me' here, 'peer' when the other side revoked. */
  revokedBy: 'me' | 'peer' | null;
  addresses: string[];
  capabilities: Capabilities;
  peerCapabilities: Capabilities | null;
  unsupported: LinkFeature[];
  fingerprint: string;
  lastActivity: string | null;
  /** The peer's last monitor push (Slice 5); null until one arrives. */
  snapshot: MonitorSnapshot | null;
}

export type NetworkLinkView =
  | (NetworkLinkViewBase & { trust: 'own' })
  | (NetworkLinkViewBase & {
      trust: 'guest';
      shares: GuestShareView[];
      access: GuestAccessView;
      guestDirectory: GuestDirectoryRow[];
      fingerprintWords: [string, string, string] | null;
    });

export interface NetworkState {
  machineId: string;
  selfName: string;
  listening: string[];
  links: NetworkLinkView[];
  pairing: NetworkPairingView | null;
  pendingPairings: NetworkPairingView[];
  /** Added ssh machines (the slice 4 registry), for the Machines UI. */
  machines: MachineView[];
}
