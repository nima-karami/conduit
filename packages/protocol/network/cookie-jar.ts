// The cookies of one agent `localhost` port, held in memory on the viewing side (see ADR 0009).
// Secure is not recorded: the only origin is loopback, which counts as secure.
type Cookie = {
  name: string;
  value: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  sameSite: 'strict' | 'lax' | 'none';
  stored: number;
};

const MAX_COOKIES = 50;
const MAX_PAIR = 4096;
const MAX_ATTRIBUTE = 1024;
// Controls would split the header; Node refuses to send anything above U+00FF.
const UNSENDABLE = /[^\x20-\x7e\x80-\xff]/;
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS', 'TRACE'];
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

// RFC 6265 §5.1.1. `Date.parse` differs between the engines this runs in.
function cookieDate(text: string) {
  let time: number[] | undefined;
  let day: number | undefined;
  let month: number | undefined;
  let year: number | undefined;
  for (const token of text.split(/[^0-9a-z:]+/i)) {
    const clock = /^(\d\d?):(\d\d?):(\d\d?)/.exec(token);
    if (!time && clock) time = clock.slice(1).map(Number);
    else if (day === undefined && /^\d\d?(?!\d)/.test(token)) day = Number.parseInt(token, 10);
    else if (month === undefined && MONTHS.includes(token.slice(0, 3).toLowerCase()))
      month = MONTHS.indexOf(token.slice(0, 3).toLowerCase());
    else if (year === undefined && /^\d{2,4}(?!\d)/.test(token)) year = Number.parseInt(token, 10);
  }
  if (!time || day === undefined || month === undefined || year === undefined) return;
  if (year < 100) year += year < 70 ? 2000 : 1900;
  const [hour, minute, second] = time;
  if (year < 1601 || hour > 23 || minute > 59 || second > 59) return;
  const date = new Date(Date.UTC(year, month, day, hour, minute, second));
  return date.getUTCDate() === day ? date.getTime() : undefined;
}

const directory = (path: string) =>
  path.startsWith('/') ? path.slice(0, path.lastIndexOf('/')) || '/' : '/';

function parse(line: string, requestPath: string, now: number): Omit<Cookie, 'stored'> | undefined {
  if (UNSENDABLE.test(line)) return;
  const [pair, ...attributes] = line.split(';');
  const equals = pair.indexOf('=');
  if (equals < 0) return;
  const name = pair.slice(0, equals).trim();
  const value = pair.slice(equals + 1).trim();
  if (!name || name.length + value.length > MAX_PAIR) return;
  const cookie = {
    name,
    value,
    path: directory(requestPath),
    expires: Number.POSITIVE_INFINITY,
    httpOnly: false,
    sameSite: 'lax' as Cookie['sameSite'],
  };
  let maxAge: number | undefined;
  let domain = '';
  for (const attribute of attributes) {
    const [key, ...rest] = attribute.split('=');
    const data = rest.join('=').trim();
    if (data.length > MAX_ATTRIBUTE) continue;
    switch (key.trim().toLowerCase()) {
      case 'path':
        cookie.path = data.startsWith('/') ? data : directory(requestPath);
        break;
      case 'domain':
        if (data) domain = data.replace(/^\./, '').toLowerCase();
        break;
      case 'expires':
        cookie.expires = cookieDate(data) ?? cookie.expires;
        break;
      case 'max-age':
        if (/^-?\d+$/.test(data)) maxAge = Number(data);
        break;
      case 'httponly':
        cookie.httpOnly = true;
        break;
      case 'samesite': {
        const mode = data.toLowerCase();
        cookie.sameSite = mode === 'strict' || mode === 'none' ? mode : 'lax';
      }
    }
  }
  if (domain && domain !== 'localhost') return;
  if (maxAge !== undefined) cookie.expires = maxAge > 0 ? now + maxAge * 1000 : 0;
  return cookie;
}

function matches(cookiePath: string, path: string) {
  return (
    path === cookiePath ||
    (path.startsWith(cookiePath) && (cookiePath.endsWith('/') || path[cookiePath.length] === '/'))
  );
}

export function createCookieJar(now: () => number) {
  // Insertion order is creation order: replacing a key keeps its place.
  const cookies = new Map<string, Cookie>();
  let sequence = 0;
  function dropExpired() {
    const time = now();
    for (const [key, cookie] of cookies) if (cookie.expires <= time) cookies.delete(key);
  }
  function select(path: string, include: (cookie: Cookie) => boolean) {
    dropExpired();
    const requested = path.split('?')[0];
    return [...cookies.values()]
      .filter((cookie) => matches(cookie.path, requested) && include(cookie))
      .sort((a, b) => b.path.length - a.path.length)
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join('; ');
  }
  return {
    // `script` marks a write through `document.cookie`, which may not touch HttpOnly.
    store(setCookie: string[], path: string, { script }: { script?: boolean } = {}) {
      for (const line of setCookie) {
        const cookie = parse(line, path.split('?')[0], now());
        if (!cookie) continue;
        // Neither a name nor a path can hold a control character, so NUL cannot collide.
        const key = `${cookie.name}\0${cookie.path}`;
        dropExpired();
        if (script && (cookie.httpOnly || cookies.get(key)?.httpOnly)) continue;
        if (cookie.expires <= now()) {
          cookies.delete(key);
          continue;
        }
        cookies.set(key, { ...cookie, stored: sequence++ });
        // Over the limit, the cookie stored longest ago goes first.
        while (cookies.size > MAX_COOKIES) {
          const [oldest] = [...cookies].reduce((a, b) => (b[1].stored < a[1].stored ? b : a));
          cookies.delete(oldest);
        }
      }
    },
    header(
      path: string,
      {
        crossSite,
        method,
        navigation,
      }: { crossSite: boolean; method: string; navigation: boolean },
    ) {
      const lax = navigation && SAFE_METHODS.includes(method.toUpperCase());
      return select(
        path,
        ({ sameSite }) => !crossSite || sameSite === 'none' || (sameSite === 'lax' && lax),
      );
    },
    visible(path: string) {
      return select(path, (cookie) => !cookie.httpOnly);
    },
  };
}
