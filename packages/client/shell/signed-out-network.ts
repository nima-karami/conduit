import type { NetworkStore } from './seams';

const signedOut = async () => ({ ok: false, error: 'signed_out' }) as const;

/** The network of a client nobody has signed in to: local work, and nothing from the Cloud. */
export function createSignedOutNetwork(): NetworkStore {
  return {
    directory: () => null,
    status: () => 'signed-out',
    preferences: () => null,
    setPreferences: () => {},
    thisMachine: null,
    subscribe: () => () => {},
    retry: () => {},
    cloud: { call: signedOut, library: signedOut },
    origin: null,
  };
}
