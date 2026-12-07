import type { InviteAddress } from '../contracts/network-state';
import { parseHostPort } from './host-port';

export interface ParsedGuestInvite {
  addresses: InviteAddress[];
  code: string;
}

function adjacentPairingAddress(linkAddress: string): string | null {
  const endpoint = parseHostPort(linkAddress);
  if (!endpoint || endpoint.port === 65535) return null;
  return `${linkAddress.slice(0, linkAddress.lastIndexOf(':') + 1)}${endpoint.port + 1}`;
}

export function formatGuestInvite(
  addresses: readonly InviteAddress[],
  code: readonly string[],
): string {
  const lines = addresses.map(({ linkAddress, pairingAddress }) =>
    adjacentPairingAddress(linkAddress) === pairingAddress
      ? linkAddress
      : `${linkAddress} (${pairingAddress})`,
  );
  return ['Conduit invite', lines[0], code.join(' '), ...lines.slice(1)].join('\n');
}

export function parseGuestInvite(_input: string): ParsedGuestInvite | null {
  return null;
}
