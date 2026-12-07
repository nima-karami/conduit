import type { InviteAddress } from '../contracts/network-state';
import { parseHostPort } from './host-port';
import { normalizeCode } from './pairing-code';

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

const ADDRESS = /^(\[[\da-f:.]+\]:\d{1,5}|[a-z\d._-]+:\d{1,5})(?:\s*\(([^\s()]+)\))?$/i;

function inviteAddress(line: string): InviteAddress | null {
  const match = ADDRESS.exec(line);
  if (!match) return null;
  const [, linkAddress, explicit] = match;
  const pairingAddress = explicit ?? adjacentPairingAddress(linkAddress);
  const link = parseHostPort(linkAddress);
  const pairing = pairingAddress && parseHostPort(pairingAddress);
  return link && pairing && pairingAddress && link.host === pairing.host
    ? { linkAddress, pairingAddress }
    : null;
}

export function parseGuestInvite(input: string): ParsedGuestInvite | null {
  const lines = input
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s>“‘"']+|[\s”’"']+$/g, ''))
    .filter(Boolean);
  const header = lines.findIndex((line) => /^conduit invite$/i.test(line));
  const body: string[] = [];
  for (const line of lines.slice(header + 1)) {
    const previous = body.at(-1);
    const joined = `${previous} ${line}`;
    if (previous && line.startsWith('(') && inviteAddress(joined)) body[body.length - 1] = joined;
    else body.push(line);
  }
  const firstAddress = body.findIndex((line) => inviteAddress(line) !== null);
  if (firstAddress < 0) return null;

  const addresses: InviteAddress[] = [];
  let candidate = '';
  let code: string | null = null;
  for (const line of body.slice(firstAddress)) {
    const address = inviteAddress(line);
    if (address) {
      if (!addresses.some((item) => item.pairingAddress === address.pairingAddress))
        addresses.push(address);
    } else if (code === null && /^[a-z]+(?:[ -]+[a-z]+)*$/i.test(line)) {
      candidate = [candidate, line].filter(Boolean).join(' ');
      code = normalizeCode(candidate);
      if (code === null && candidate.split(/[ -]+/).length >= 3) return null;
    } else {
      break;
    }
  }
  return code && addresses.length <= GUEST_INVITE_MAX_ADDRESSES ? { addresses, code } : null;
}

export const GUEST_INVITE_MAX_ADDRESSES = 16;
