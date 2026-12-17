// One shared copy of the network state for every component: the host pushes network:state on each
// change, and the first subscriber asks once for the current state (plan CON-41, Architecture).

import { useSyncExternalStore } from 'react';
import type { NetworkState } from '../src/contracts/network-state';
import type { Capability } from '../src/contracts/remote-principal';
import type { GuestNetworkRequest, GuestNetworkResult } from '../src/protocol';
import { post, subscribe as subscribeHost } from './bridge';
import { requestHost } from './host-request';

let state: NetworkState | null = null;
let started = false;
const listeners = new Set<() => void>();

function keepAwaitingSnapshots(next: NetworkState): NetworkState {
  if (state?.machineId !== next.machineId || !state.links.length) return next;
  const previous = new Map(state.links.map((link) => [link.machineId, link]));
  const retained = new Set<string>();
  const links = next.links.map((link) => {
    if (
      link.trust !== 'own' ||
      link.transport !== 'ssh' ||
      link.snapshot !== null ||
      link.state === 'revoked' ||
      link.state === 'identity-changed' ||
      link.state === 'incompatible' ||
      link.peerCapabilities?.monitor === false
    )
      return link;
    const before = previous.get(link.machineId);
    if (
      !before?.snapshot ||
      before.linkId !== link.linkId ||
      before.peerCapabilities?.monitor === false
    )
      return link;
    // A restarted controller publishes its link state before it receives the first monitor snapshot.
    retained.add(link.machineId);
    const awaiting = link.state === 'up' || link.state === 'degraded';
    return { ...link, state: awaiting ? ('down' as const) : link.state, snapshot: before.snapshot };
  });
  if (!retained.size) return next;
  const machines = next.machines.map((machine) =>
    retained.has(machine.machine_id) && (machine.state === 'up' || machine.state === 'degraded')
      ? { ...machine, state: 'down' as const }
      : machine,
  );
  return { ...next, links, machines };
}

function start(): void {
  if (started) return;
  started = true;
  subscribeHost((m) => {
    if (m.type !== 'network:state') return;
    state = keepAwaitingSnapshots(m.state);
    for (const l of [...listeners]) l();
  });
  post({ type: 'network:get' });
}

/** Non-hook access, for stores outside React. Subscribing is what starts the one host feed. */
export function subscribeNetworkState(cb: () => void): () => void {
  listeners.add(cb);
  start();
  return () => {
    listeners.delete(cb);
  };
}

export const getNetworkState = (): NetworkState | null => state;

export function useNetworkState(): NetworkState | null {
  return useSyncExternalStore(subscribeNetworkState, getNetworkState, getNetworkState);
}

export async function setLinkCapability(
  machineId: string,
  capability: Capability,
  on: boolean,
  expectedToken: string,
): Promise<'ok' | 'conflict' | 'failed'> {
  const reply = await requestHost(
    (requestId) => ({
      type: 'network:setCapability',
      requestId,
      machineId,
      capability,
      on,
      expectedToken,
    }),
    ['network:capabilityResult'],
    15_000,
  );
  if (reply?.result === 'conflict') post({ type: 'network:get' });
  return reply?.result ?? 'failed';
}

export async function guestNetworkCall(request: GuestNetworkRequest): Promise<GuestNetworkResult> {
  const reply = await requestHost(
    (requestId) => ({ type: 'network:guest', requestId, ...request }),
    ['network:guestResult'],
    15_000,
  );
  return reply?.result ?? { ok: false, message: 'The Conduit server did not respond.' };
}
