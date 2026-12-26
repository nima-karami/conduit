export function safePath(path: string) {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('#')) return false;
  try {
    const parts = path.split('?')[0].split('/').map(decodeURIComponent);
    return (
      parts[1] !== '__conduit' &&
      parts.every((part) => part !== '.' && part !== '..' && !/[\\/\0]/.test(part))
    );
  } catch {
    return false;
  }
}

// Takes `URL.hostname`, which has already canonicalised numeric spellings. A v4-mapped v6
// address reaches the same interface as the v4 one, so it is judged as that.
function ipv4(host: string) {
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}\]$/.exec(host);
  if (mapped) {
    const high = Number.parseInt(mapped[1], 16);
    return [high >> 8, high & 255];
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return host.split('.').map(Number);
}

export function isLoopbackHost(host: string) {
  const name = host.replace(/\.$/, '');
  return (
    name === 'localhost' ||
    name.endsWith('.localhost') ||
    name === '[::1]' ||
    ipv4(name)?.[0] === 127
  );
}

// IANA's special-purpose and multicast ranges; every other IPv4 address is global unicast. The
// benchmarking range, 198.18/15, is left out on purpose: VPN and proxy tools answer every public
// name with it, and no private host lives there.
const RESERVED: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  // Carrier-grade NAT, which VPNs also number their peers from.
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
];
const number = (parts: number[]) => parts.reduce((all, part) => all * 256 + part, 0);
const globalV4 = (address: number) =>
  !RESERVED.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    return Math.floor(address / size) === Math.floor(number(base.split('.').map(Number)) / size);
  });

/** The eight groups of a bracketed IPv6 `URL.hostname`, which never spells IPv4 in dots. */
function groups(host: string) {
  const [left, right] = host.slice(1, -1).split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const zeros = right === undefined ? [] : Array(8 - head.length - tail.length).fill('0');
  return [...head, ...zeros, ...tail].map((group) => Number.parseInt(group, 16));
}

function globalV6(host: string) {
  const [a, b, c, d, e, f, g, h] = groups(host);
  const embedded = (high: number, low: number) => globalV4(high * 65536 + low);
  const zeros = a === 0 && b === 0 && c === 0 && d === 0 && e === 0;
  // IPv4-mapped and IPv4-compatible.
  if (zeros && (f === 0xffff || f === 0)) return embedded(g, h);
  // NAT64, and the prefix for a network's own translator.
  if (a === 0x64 && b === 0xff9b && (c === 1 || (c === 0 && d === 0 && e === 0 && f === 0)))
    return embedded(g, h);
  // Global unicast is 2000::/3, less the protocol and documentation blocks inside it.
  if (a < 0x2000 || a > 0x3fff) return false;
  if (a === 0x2002) return embedded(b, c);
  return !((a === 0x2001 && (b < 0x200 || b === 0xdb8)) || (a === 0x3fff && b < 0x1000));
}

/** Not public: anything but a global unicast address. Loopback is `isLoopbackHost`'s to say. */
export function isPrivateHost(host: string) {
  const name = host.replace(/\.$/, '');
  if (name.endsWith('.local')) return true;
  if (isLoopbackHost(name)) return false;
  if (name.startsWith('[')) return !globalV6(name);
  const address = ipv4(name);
  return !!address && !globalV4(number(address));
}

// Narrower than isLoopbackHost on purpose: the Engine dials only the agent's `localhost`.
export function isServedHost(host: string) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(host);
}

export function localhostRedirect(path: string, location: string, port: number) {
  const base = new URL(path, `http://localhost:${port}`);
  if (!URL.canParse(location, base)) return;
  const url = new URL(location, base);
  if (
    url.protocol !== 'http:' ||
    url.username ||
    url.password ||
    !isServedHost(url.hostname) ||
    Number(url.port || 80) !== port ||
    !safePath(url.pathname)
  )
    return;
  return url.pathname + url.search + url.hash;
}

export function localhostRequestHeaders(raw: Record<string, string> = {}) {
  const headers: Record<string, string> = Object.create(null);
  for (const [name, value] of Object.entries(raw)) {
    if (
      /^(?:cookie|authorization|origin|referer|host|connection|content-length|transfer-encoding|upgrade|forwarded|proxy-.*|sec-.*|x-forwarded-.*)$/i.test(
        name,
      )
    )
      continue;
    if (/^[a-z0-9-]+$/i.test(name) && typeof value === 'string' && !/[\r\n]/.test(value))
      headers[name] = value;
  }
  return headers;
}
