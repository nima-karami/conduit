import type { AcceptedChannel, Channel } from './channel';
import type { ChannelKind } from './channel-messages';
import type { CloudCallerHooks } from './cloud-caller';
import type { NetworkEvent } from './directory';
import type { Admission, CloudKeys, DeviceCertificate, DeviceKeys } from './identity';

/** One device's live connection to the network, shared by engines, browsers and Desktop. */
export interface NetworkPeer {
  readonly device: string;
  /** Throws ChannelClosed when the device can't be reached or may not be. */
  open(to: string, kind: ChannelKind, name: string): Promise<Channel>;
  /** The certificate is already verified. Whether this person may do anything is the listener's to ask. */
  accept(listener: (from: DeviceCertificate, channel: AcceptedChannel) => void): void;
  onEvent(listener: (event: NetworkEvent) => void): () => void;
  state(): 'connecting' | 'online' | 'offline';
  onState(listener: () => void): () => void;
  close(): Promise<void>;
}
export type NetworkPeerOptions = {
  origin: string;
  keys: DeviceKeys;
  certificate: () => Promise<string>;
  cloudKeys: () => Promise<CloudKeys>;
  /** Engines check the snapshot's revoked list; a client leaves it out and asks `peers/:id`. */
  revoked?: (device: string) => boolean;
  /** Settles when `revoked` first has a list to answer from. What arrives earlier waits for it. */
  revokedKnown?: Promise<void>;
  /** Stable for this page, including after sleep. */
  connectionId?: string;
  /** Limit unacknowledged bytes per link. A smaller window still has to reach one progress report. */
  sendWindowBytes?: number;
  /** Wall clock used for frame timestamps and arrivals. */
  frameClock?: () => number;
  // Retry once with a fresh page id, preserving this peer and its listeners.
  onConnectionLimit?: (retry: () => void) => void;
  /** Engines observe network changes without putting OS dependencies in the browser. */
  onNetworkChange?: (wake: () => void) => () => void;
  /** The engine can use the same admission for its first directory read and heartbeat. */
  onRelayOnline?: (admission: Admission) => void;
  signal?: AbortSignal;
  cloudHooks?: CloudCallerHooks;
};
export type ConnectNetworkPeer = (options: NetworkPeerOptions) => NetworkPeer;
