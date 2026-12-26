import { describe, expect, it } from 'vitest';
import { createCookieJar } from './cookie-jar';

const start = Date.UTC(2026, 0, 1);
function jar() {
  const clock = { now: start };
  return { clock, ...createCookieJar(() => clock.now) };
}
const same = { crossSite: false, method: 'GET', navigation: false };

describe('path', () => {
  it('matches whole segments only, longest path first', () => {
    const j = jar();
    j.store(['a=1; Path=/', 'b=2; Path=/app', 'c=3; Path=/app/'], '/');
    expect(j.header('/app/x?q=/z', same)).toBe('c=3; b=2; a=1');
    expect(j.header('/app', same)).toBe('b=2; a=1');
    expect(j.header('/apple', same)).toBe('a=1');
  });

  it('defaults to the directory of the request, also for a relative Path', () => {
    const j = jar();
    j.store(['a=1', 'b=2; Path=relative', 'c=3; Path='], '/x/y/z?q=/other');
    expect(j.header('/x/y/other', same)).toBe('a=1; b=2; c=3');
    expect(j.header('/x', same)).toBe('');
    j.store(['root=1'], '/page');
    expect(j.header('/', same)).toBe('root=1');
  });

  it('keeps one cookie per name and path', () => {
    const j = jar();
    j.store(['a=1; Path=/', 'a=2; Path=/x'], '/');
    j.store(['a=3; Path=/'], '/');
    expect(j.header('/x', same)).toBe('a=2; a=3');
  });
});

describe('expiry', () => {
  it.each([
    'Thu, 01 Jan 2026 00:01:00 GMT',
    'Thursday, 01-Jan-26 00:01:00 GMT',
    'Thu Jan  1 00:01:00 2026',
  ])('reads Expires %s', (date) => {
    const j = jar();
    j.store([`a=1; Expires=${date}`], '/');
    j.clock.now = start + 59_000;
    expect(j.header('/', same)).toBe('a=1');
    j.clock.now = start + 60_000;
    expect(j.header('/', same)).toBe('');
    expect(j.visible('/')).toBe('');
  });

  it('lets Max-Age win over Expires in either order', () => {
    const j = jar();
    j.store(
      [
        'a=1; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
        'b=2; Expires=Fri, 01 Jan 2027 00:00:00 GMT; Max-Age=60',
      ],
      '/',
    );
    expect(j.header('/', same)).toBe('a=1; b=2');
    j.clock.now = start + 60_000;
    expect(j.header('/', same)).toBe('');
  });

  it.each(['Max-Age=0', 'Max-Age=-1', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'])(
    'deletes with %s',
    (attribute) => {
      const j = jar();
      j.store(['a=1', 'b=2'], '/');
      j.store([`a=; ${attribute}`], '/');
      expect(j.header('/', same)).toBe('b=2');
    },
  );

  it.each(['Max-Age=soon', 'Max-Age=1.5', 'Expires=tomorrow', 'Expires=31 Feb 2000 00:00:00'])(
    'ignores the malformed %s',
    (attribute) => {
      const j = jar();
      j.store([`a=1; ${attribute}`], '/');
      j.clock.now = start + 1e12;
      expect(j.header('/', same)).toBe('a=1');
    },
  );
});

it('sends Secure cookies, because loopback is a secure context', () => {
  const j = jar();
  j.store(['a=1; Secure'], '/');
  expect(j.header('/', same)).toBe('a=1');
  expect(j.visible('/')).toBe('a=1');
});

it('hides HttpOnly cookies from the page and still sends them', () => {
  const j = jar();
  j.store(['a=1; httponly', 'b=2'], '/');
  expect(j.visible('/')).toBe('b=2');
  expect(j.header('/', same)).toBe('a=1; b=2');
});

describe('from a page script', () => {
  const script = { script: true };

  it('ignores an HttpOnly cookie and stores the rest', () => {
    const j = jar();
    j.store(['a=1; HttpOnly', 'b=2'], '/', script);
    expect(j.header('/', same)).toBe('b=2');
  });

  it.each(['a=2', 'a=2; HttpOnly', 'a=; Max-Age=0', 'a=; Expires=Thu, 01 Jan 1970 00:00:00 GMT'])(
    'leaves an HttpOnly cookie alone against %s',
    (line) => {
      const j = jar();
      j.store(['a=1; HttpOnly'], '/');
      j.store([line], '/', script);
      expect(j.header('/', same)).toBe('a=1');
      expect(j.visible('/')).toBe('');
    },
  );

  it('may use the same name on another path, and replace an expired HttpOnly cookie', () => {
    const j = jar();
    j.store(['a=1; HttpOnly; Max-Age=1'], '/');
    j.store(['a=2; Path=/x'], '/', script);
    expect(j.header('/x', same)).toBe('a=2; a=1');
    j.clock.now += 1000;
    j.store(['a=3'], '/', script);
    expect(j.visible('/x')).toBe('a=2; a=3');
  });
});

it.each([
  [false, 'POST', false, 's=1; l=1; d=1; n=1'],
  [true, 'GET', true, 'l=1; d=1; n=1'],
  [true, 'head', true, 'l=1; d=1; n=1'],
  [true, 'GET', false, 'n=1'],
  [true, 'POST', true, 'n=1'],
  [true, 'DELETE', false, 'n=1'],
])('SameSite with crossSite %s, %s, navigation %s', (crossSite, method, navigation, expected) => {
  const j = jar();
  j.store(['s=1; SameSite=Strict', 'l=1; samesite=lax', 'd=1', 'n=1; SameSite=None'], '/');
  expect(j.header('/', { crossSite, method, navigation })).toBe(expected);
});

it('accepts only its own host as Domain', () => {
  const j = jar();
  j.store(
    [
      'a=1; Domain=localhost',
      'b=1; Domain=.LOCALHOST',
      'c=1; Domain=',
      'd=1; Domain=example.org',
      'e=1; Domain=app.localhost',
      'f=1; Domain=host',
      'g=1; Domain=localhost; Domain=example.org',
    ],
    '/',
  );
  expect(j.header('/', same)).toBe('a=1; b=1; c=1');
});

it('ignores malformed input', () => {
  const j = jar();
  j.store(['', ';', 'novalue', '=1', '  =  ; Path=/'], '/');
  expect(j.header('/', same)).toBe('');
  j.store([' a = x=y ; ; Unknown; =', 'e='], '/');
  expect(j.header('/', same)).toBe('a=x=y; e=');
});

it('refuses control characters and anything a header cannot carry', () => {
  const j = jar();
  const bad = ['\r', '\n', '\0', '\t', '\x1f', '\x7f', '\u2028'];
  j.store(
    bad.flatMap((c, i) => [`v${i}=a${c}b`, `n${i}${c}x=1`, `p${i}=1; Path=/${c}`]),
    '/',
  );
  expect(j.header('/', same)).toBe('');
  expect(j.visible('/')).toBe('');
});

describe('limits', () => {
  it('holds 4096 characters of name and value, and no more', () => {
    const j = jar();
    j.store([`a=${'x'.repeat(4095)}`, `b=${'x'.repeat(4096)}`], '/');
    expect(j.header('/', same)).toBe(`a=${'x'.repeat(4095)}`);
  });

  it('holds 50 cookies and drops the one stored longest ago', () => {
    const j = jar();
    for (let i = 0; i < 50; i++) j.store([`c${i}=1`], '/');
    j.store(['c0=2'], '/');
    j.store(['new=1'], '/');
    const names = j
      .header('/', same)
      .split('; ')
      .map((pair) => pair.split('=')[0]);
    expect(names).toHaveLength(50);
    expect(names).not.toContain('c1');
    expect(names[0]).toBe('c0');
    expect(names.at(-1)).toBe('new');
  });

  it('drops expired cookies before live ones', () => {
    const j = jar();
    for (let i = 0; i < 49; i++) j.store([`c${i}=1`], '/');
    j.store(['brief=1; Max-Age=1'], '/');
    j.clock.now += 1000;
    j.store(['new=1'], '/');
    expect(j.header('/', same)).toContain('c0=1');
    expect(j.header('/', same)).toContain('new=1');
  });
});
