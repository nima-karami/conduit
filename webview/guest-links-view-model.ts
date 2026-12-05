import type {
  InviteAddress,
  NetworkLinkView,
  PairingViewState,
} from '../src/contracts/network-state';
import { parseHostPort } from '../src/network/host-port';

export function inviteEndpoints(input: string) {
  const linkAddress = input.trim();
  const endpoint = parseHostPort(linkAddress);
  if (!endpoint || endpoint.port === 65535 || /\s/.test(endpoint.host)) return null;
  return {
    address: `${linkAddress.slice(0, linkAddress.lastIndexOf(':') + 1)}${endpoint.port + 1}`,
    linkAddress,
  };
}

export function inviteForwardingPorts(addresses: readonly InviteAddress[]): string | null {
  const address = addresses[0];
  if (!address) return null;
  const link = parseHostPort(address.linkAddress);
  const pairing = parseHostPort(address.pairingAddress);
  return link && pairing ? `${link.port} and ${pairing.port}` : null;
}

export function pairingDialogStage(
  pairingId: string,
  currentId: string | undefined,
  currentStage: PairingViewState | undefined,
): PairingViewState | undefined {
  if (!pairingId) return undefined;
  return currentId === pairingId ? currentStage : 'cancelled';
}

export function canRetryGuestJoin(mode: 'invite' | 'join', stage: PairingViewState | undefined) {
  return (
    mode === 'join' &&
    stage !== undefined &&
    !['showing-code', 'connecting', 'confirm', 'waiting-peer', 'done'].includes(stage)
  );
}

export function pairingName(announced: string | null | undefined, edited: string | null) {
  const peer = announced?.trim() ?? '';
  return { labelName: peer || 'them', value: edited ?? peer };
}

export function canShareGuestLink(link: Pick<NetworkLinkView, 'trust' | 'state'>): boolean {
  return link.trust === 'guest' && link.state !== 'revoked' && link.state !== 'identity-changed';
}

export function visibleLink(link: Pick<NetworkLinkView, 'trust' | 'state' | 'revokedBy'>): boolean {
  return link.trust !== 'guest' || link.state !== 'revoked' || link.revokedBy !== 'me';
}

export function guestLinkStatus(
  link: Pick<NetworkLinkView, 'state' | 'since' | 'revokedBy'>,
): string {
  switch (link.state) {
    case 'up':
      return 'Up';
    case 'down':
      return `Down since ${new Date(link.since).toLocaleString()}`;
    case 'revoked':
      return link.revokedBy === 'peer' ? 'Revoked by peer' : 'Revoked';
    case 'identity-changed':
      return 'Identity changed';
    case 'connecting':
      return 'Connecting…';
    case 'degraded':
      return 'Degraded';
    case 'incompatible':
      return 'Incompatible';
  }
}

const PAIRING_STATUS: Record<PairingViewState, string> = {
  'showing-code': 'Waiting for your guest to join…',
  connecting: 'Connecting…',
  confirm: '',
  'waiting-peer': 'Waiting for the other person to confirm…',
  done: 'Guest link connected.',
  expired: 'This invite has expired. Start a new invite.',
  used: 'This invite has already been used.',
  'wrong-code': 'The invite words did not match.',
  mismatch: 'The fingerprints did not match. Ask for a new invite.',
  declined: 'The invite was declined.',
  unreachable: 'Could not reach that address. Check the address and your connection.',
  'already-linked':
    'This machine is already linked. Remove the existing link before inviting it again.',
  'peer-already-linked': 'The other Conduit still has a link to you. Ask them to remove it.',
  'guest-store-unavailable': 'Guest link storage is read-only here. Make it writable, then retry.',
  'peer-guest-store-unavailable':
    'Guest link storage is read-only on the other Conduit. Ask them to make it writable.',
  'wrong-trust': "This isn't a guest invite.",
  'trust-conflict':
    'This machine is linked with a different trust level. Remove the existing link before pairing it as a guest.',
  'different-owner': 'This invite belongs to a different owner.',
  incompatible: 'The other person is using an incompatible version of Conduit.',
  failed: 'Could not complete the invite. Ask for a new invite.',
  cancelled: 'The invite was cancelled.',
};

export function pairingStatus(stage: PairingViewState, peerName?: string | null): string {
  if (peerName) {
    if (stage === 'already-linked') return `Remove ${peerName} first, then retry.`;
    if (stage === 'peer-already-linked')
      return `${peerName}’s Conduit still has a link to you. Ask ${peerName} to remove it.`;
  }
  return PAIRING_STATUS[stage];
}
