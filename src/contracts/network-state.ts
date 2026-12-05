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
  | 'incompatible'
  | 'failed'
  | 'cancelled';

export interface NetworkPairingView {
  pairingId: string;
  /** Unknown to the joiner until it receives the inviter's authenticated transcript. */
  trust?: LinkTrust | null;
  role: 'opener' | 'joiner';
  state: PairingViewState;
  code: [string, string, string] | null;
  expiresAt: string | null;
  fingerprint: string | null;
  fingerprintWords?: [string, string, string] | null;
  peerName: string | null;
  peerMachineId: string | null;
}

/** The local owner's durable grant of messaging access to a specific guest. */
export interface GuestShareView {
  linkId: string;
  sessionId: string;
  label: string;
}

/** One linked machine as C2 reports it (link.list, network.changed). */
export interface NetworkLinkView {
  machineId: string;
  editToken: string;
  name: string;
  trust: LinkTrust;
  /** The stable identifier used by guest share and removal requests. */
  linkId?: string;
  /** Local sessions shared with this guest. */
  shares?: GuestShareView[];
  fingerprintWords?: [string, string, string];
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

export interface NetworkState {
  machineId: string;
  selfName: string;
  listening: string[];
  links: NetworkLinkView[];
  pairing: NetworkPairingView | null;
  /** Added ssh machines (the slice 4 registry), for the Machines UI. */
  machines: MachineView[];
}
