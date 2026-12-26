import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { isLoopbackHost, isPrivateHost } from '@conduit/protocol/network/localhost-page';
import {
  buildPreviewUrl,
  isPreviewContentType,
  MAX_PREVIEW_BYTES,
  parsePreviewUrl,
} from '@conduit/workspace/preview-url';

const ALIAS_PREFIX = 'remote';
const ATTACH_TIMEOUT_MS = 15_000;
type Owner = { window: number; machine: string; channel: object };
export type RemotePreviewLease = Owner & {
  token: string;
  url: string;
  rootToken: string;
  signal: AbortSignal;
};
type Ticket = {
  lease: RemotePreviewLease;
  end(): void;
  attachTimeout: NodeJS.Timeout;
  guest?: number;
};

export function isRemotePreviewToken(token: string): boolean {
  return token.startsWith(ALIAS_PREFIX);
}

export function createRemotePreviewAliases() {
  const tickets = new Map<string, Ticket>();
  const guests = new Map<number, string>();
  function revoke(matches: (ticket: Ticket) => boolean) {
    for (const ticket of tickets.values()) {
      if (matches(ticket)) ticket.end();
    }
  }
  return {
    issue(owner: Owner, source: string): RemotePreviewLease | null {
      const address = parsePreviewUrl(source);
      if (!address || isRemotePreviewToken(address.token)) return null;
      const token =
        ALIAS_PREFIX +
        BigInt('0x' + randomBytes(16).toString('hex'))
          .toString(36)
          .padStart(25, '0');
      if (tickets.has(token)) return null;
      const lifetime = new AbortController();
      const lease: RemotePreviewLease = {
        ...owner,
        token,
        url: buildPreviewUrl(token, address.segments),
        rootToken: address.token,
        signal: lifetime.signal,
      };
      function end() {
        clearTimeout(attachTimeout);
        tickets.delete(token);
        lifetime.abort();
      }
      const attachTimeout = setTimeout(end, ATTACH_TIMEOUT_MS);
      attachTimeout.unref();
      tickets.set(token, { lease, end, attachTimeout });
      return lease;
    },
    get: (token: string) => tickets.get(token)?.lease,
    bound(token: string) {
      const ticket = tickets.get(token);
      return ticket?.guest !== undefined ? ticket.lease : undefined;
    },
    claim(token: string, window: number, guest: number, restrictWebRTC: () => void) {
      const ticket = tickets.get(token);
      if (!ticket || ticket.lease.window !== window) return false;
      if (ticket.guest !== undefined) return ticket.guest === guest;
      if (guests.has(guest)) return false;
      restrictWebRTC();
      clearTimeout(ticket.attachTimeout);
      ticket.guest = guest;
      guests.set(guest, token);
      return true;
    },
    canRead(token: string, window: number, guest: number) {
      const ticket = tickets.get(token);
      return ticket?.lease.window === window && ticket.guest === guest;
    },
    revokeChannel: (channel: object) => revoke((ticket) => ticket.lease.channel === channel),
    revokeWindow: (window: number) => revoke((ticket) => ticket.lease.window === window),
    isRemoteGuest: (guest: number) => guests.has(guest),
    revokeGuest(guest: number) {
      const token = guests.get(guest);
      if (token) tickets.get(token)?.end();
      guests.delete(guest);
    },
  };
}

export function parseRemotePreviewRequest(url: string, method: string) {
  if (method !== 'GET' && method !== 'HEAD') return null;
  const address = parsePreviewUrl(url);
  return address && isRemotePreviewToken(address.token) ? address : null;
}

export function remotePreviewHeaders(contentType: unknown, size: number): Headers | null {
  if (
    !isPreviewContentType(contentType) ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > MAX_PREVIEW_BYTES
  ) {
    return null;
  }
  return new Headers({
    'cache-control': 'no-store',
    'content-length': String(size),
    'content-type': contentType,
    'x-content-type-options': 'nosniff',
  });
}

// These predicates take `URL.hostname`: brackets around IPv6, numeric spellings canonical.
const isLocalHost = (host: string) => isLoopbackHost(host) || isPrivateHost(host);

function hostname(url: string) {
  const target = URL.parse(url);
  return !target || target.protocol === 'file:' ? '' : target.hostname;
}

const literal = (host: string) => isIP(host.replace(/^\[|\]$/g, '')) !== 0;

function isAllowedPreviewAddress(address: string) {
  const version = isIP(address);
  if (version === 0) return false;
  // A zoned address does not parse, and only link-local ones carry a zone.
  const host = hostname(`http://${version === 6 ? `[${address}]` : address}`);
  return !!host && !isLocalHost(host);
}

export function remotePreviewNetworkAllowed(url: string, allowed: boolean): boolean {
  if (!allowed) return false;
  const host = hostname(url);
  return !!host && !isLocalHost(host);
}

export async function resolveRemotePreviewNetwork(
  url: string,
  resolve: (host: string) => Promise<readonly string[]>,
): Promise<boolean> {
  if (!remotePreviewNetworkAllowed(url, true)) return false;
  const host = hostname(url);
  if (literal(host)) return true;
  try {
    const addresses = await resolve(host.replace(/\.$/, ''));
    return addresses.length > 0 && addresses.every(isAllowedPreviewAddress);
  } catch {
    return false;
  }
}

type PreviewRequest = { url: string; method: string; window?: number; guest?: number };
type PreviewAccess = ReturnType<typeof createRemotePreviewAliases>;

export function previewRequestDecision(
  aliases: PreviewAccess,
  request: PreviewRequest,
  networkAllowed: boolean,
): 'allow' | 'missing' | 'blocked' {
  const address = parsePreviewUrl(request.url);
  const { window, guest } = request;
  const remoteGuest = guest !== undefined && aliases.isRemoteGuest(guest);

  if (address && isRemotePreviewToken(address.token)) {
    return parseRemotePreviewRequest(request.url, request.method) &&
      window !== undefined &&
      guest !== undefined &&
      aliases.canRead(address.token, window, guest)
      ? 'allow'
      : 'missing';
  }
  if (address) return remoteGuest ? 'missing' : 'allow';
  const allowed = remoteGuest
    ? remotePreviewNetworkAllowed(request.url, networkAllowed)
    : networkAllowed;
  return allowed ? 'allow' : 'blocked';
}
