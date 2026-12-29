import type { engineRequest, JoinCode } from '@conduit/protocol/network/identity';
import type { NetworkResult } from '@conduit/protocol/network/result';
import type * as z from '@conduit/protocol/zod-mini';

export type LocalNetworkState = { removalWarning?: string } & (
  | {
      state: 'signed_out';
      removalPending?: true;
      removalFailed?: true;
      engine?: z.infer<typeof engineRequest>;
    }
  | { state: 'waiting'; code: string; verifyUrl: string; expiresAt: number }
  | { state: 'owned'; owner: string }
  | { state: 'expired' }
  | { state: 'refused'; reason?: 'removal_storage' | 'identity_storage' }
  | { state: 'connected'; origin: string; machine: string; person: string }
);
export type SignOutRemainder = 'keys' | 'library' | 'letters' | 'installed settings';
export type LocalSignOutResult = NetworkResult<void> & { remaining?: readonly SignOutRemainder[] };

// Local callers may set up this engine. No method accepts a route to another one.
export interface LocalNetworkCalls {
  'network.state': (params?: { prepare?: boolean }) => Promise<NetworkResult<LocalNetworkState>>;
  'network.acknowledgeRemovalWarning': (params: { id: string }) => Promise<NetworkResult<void>>;
  'network.adopt': (params: {
    origin: string;
    certificate: string;
  }) => Promise<NetworkResult<void>>;
  'network.join': (params: {
    origin: string;
  }) => Promise<NetworkResult<Pick<JoinCode, 'code' | 'verifyUrl' | 'expiresAt'>>>;
  'network.leave': (params?: {
    waitForCloud?: boolean;
    ifUnavailable?: true;
    expected?: { origin: string; person: string; machine: string };
  }) => Promise<LocalSignOutResult>;
}
