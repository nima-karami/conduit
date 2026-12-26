import type { ChannelKind } from '@conduit/protocol/network/channel-messages';
import type { CloudRoute } from '@conduit/protocol/network/cloud-api';
import type { LibraryRoute } from '@conduit/protocol/network/cloud-caller';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import type { PersonMailRequest } from '@conduit/protocol/network/person-mail-request';
import type { NetworkErrorCode, NetworkResult } from '@conduit/protocol/network/result';

export type DesktopStatus = {
  origin: string;
  state: 'signed-out' | 'starting' | 'waiting' | 'finishing' | 'signed-in' | 'signing-out';
  connection: ReturnType<NetworkPeer['state']>;
  machine: string | null;
  registered: boolean;
  failure: string | null;
};
export type DesktopLocalhostOffer = { partition: string } | { refused: 'no_access' | 'offline' };
export type DesktopRequest =
  | { op: 'status' | 'start' | 'cancel' }
  | { op: 'code'; code: string }
  | { op: 'signOut'; removeComputer: boolean }
  | { op: 'personMail'; request: PersonMailRequest }
  | { op: 'cloud'; route: CloudRoute; request: object }
  | { op: 'library'; network: string; route: LibraryRoute; request: object }
  /** A partition whose pages reach that session's `localhost`. Answered by `DesktopLocalhostOffer`. */
  | { op: 'localhost'; to: string; session: string }
  | { op: 'open'; id: string; to: string; kind: ChannelKind; name: string }
  | { op: 'send'; id: string; body: string }
  | { op: 'ack'; id: string }
  | { op: 'close'; id: string; error?: NetworkErrorCode };
export type DesktopEvent =
  | { t: 'status'; status: DesktopStatus }
  | { t: 'event'; event: NetworkEvent }
  | { t: 'data'; id: string; body: string }
  | { t: 'close'; id: string; error: NetworkErrorCode | null };
export interface DesktopNetwork {
  invoke(request: DesktopRequest): Promise<NetworkResult<unknown>>;
  subscribe(cb: (event: DesktopEvent) => void): () => void;
}
