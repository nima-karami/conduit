// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assert, canUsePasskeys, enroll, remove, signInAgain, takeReturnPlace } from './passkey';

const id = '00000000-0000-4000-8000-000000000001';
const account = {
  id,
  name: 'Ana',
  email: 'ana@example.test',
  providers: ['google'],
  passkeys: [],
  devices: [],
  owned: [],
};
const json = { id: 'key', rawId: 'key', type: 'public-key', response: {} };
const answers = new Map<string, unknown>();
const calls: { route: string; init: RequestInit }[] = [];
const get = vi.fn();
const create = vi.fn();
const go = vi.fn();
const ok = (value: unknown) => ({ ok: true, value });

function at(protocol: string, pathname = '/') {
  vi.stubGlobal('location', {
    protocol,
    pathname,
    origin: 'https://cloud.example',
    assign: go,
  });
}
beforeEach(() => {
  at('https:');
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', {
    parseRequestOptionsFromJSON: (options: object) => ({ parsed: options }),
    parseCreationOptionsFromJSON: (options: object) => ({ parsed: options }),
  });
  vi.stubGlobal('navigator', { userAgent: 'Macintosh', credentials: { get, create } });
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    const route = `${init.method} ${url.pathname.slice(4)}`;
    calls.push({ route, init });
    return new Response(JSON.stringify(answers.get(route) ?? { ok: false, error: 'invalid' }));
  });
  get.mockResolvedValue({ toJSON: () => json });
  create.mockResolvedValue({ toJSON: () => json });
  answers.set('POST passkeys/options', ok({ challenge: 'c' }));
  answers.set('POST passkeys', ok({}));
  answers.set('GET account', ok(account));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  answers.clear();
  calls.length = 0;
  sessionStorage.clear();
});

describe('confirming with a passkey', () => {
  it('gives the browser exactly what the Cloud sent, and returns its answer', async () => {
    expect(await assert({ challenge: 'c' })).toEqual({ ok: true, value: json });
    expect(get).toHaveBeenCalledWith({ publicKey: { parsed: { challenge: 'c' } } });
    expect(calls).toEqual([]);
  });

  it('tells a person who stopped from a failure', async () => {
    get.mockRejectedValue(new DOMException('', 'NotAllowedError'));
    expect(await assert({ challenge: 'c' })).toEqual({ ok: false, error: 'cancelled' });
    get.mockRejectedValue(new DOMException('', 'SecurityError'));
    expect(await assert({ challenge: 'c' })).toEqual({ ok: false, error: 'invalid' });
  });

  it('isn’t offered in Desktop, whose pages are files', async () => {
    expect(canUsePasskeys()).toBe(true);
    at('file:');
    expect(canUsePasskeys()).toBe(false);
    expect(await assert({ challenge: 'c' })).toEqual({ ok: false, error: 'unsupported' });
    expect(await enroll()).toEqual({ ok: false, error: 'unsupported' });
    expect(get).not.toHaveBeenCalled();
  });
});

describe('adding a passkey', () => {
  it('names it after the device and proves the sign-in with the cookie', async () => {
    expect(await enroll()).toEqual({ ok: true, value: undefined });
    expect(calls.map((call) => call.route)).toEqual(['POST passkeys/options', 'POST passkeys']);
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ name: 'Mac', attestation: json });
    // The Cloud finds the time of the sign-in by the cookie. A token would leave it out.
    for (const { init } of calls) {
      expect(init.credentials).toBe('same-origin');
      expect(init.headers).not.toHaveProperty('Authorization');
    }
  });

  it('asks for a sign-in when the last one is too old, before the device asks anything', async () => {
    answers.set('POST passkeys/options', { ok: false, error: 'no_access' });
    expect(await enroll()).toEqual({ ok: false, error: 'sign_in_again' });
    expect(create).not.toHaveBeenCalled();
    answers.set(`DELETE passkeys/key`, { ok: false, error: 'no_access' });
    expect(await remove('key')).toEqual({ ok: false, error: 'sign_in_again' });
  });

  it('says when this device already has one', async () => {
    create.mockRejectedValue(new DOMException('', 'InvalidStateError'));
    expect(await enroll()).toEqual({ ok: false, error: 'conflict' });
  });
});

describe('signing in again', () => {
  const place = { view: 'dashboard', section: 'library', page: 'changes' } as const;
  const leave = () => dispatchEvent(new Event('pagehide'));

  it('forgets the place when the person stays after all, so no later sign-in opens it', async () => {
    await signInAgain(place);
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true }));
    leave();
    expect(takeReturnPlace()).toEqual(place);

    await signInAgain(place);
    dispatchEvent(new Event('pointerdown'));
    leave();
    expect(takeReturnPlace()).toBeNull();
  });

  it('uses a provider the account has, and remembers the place once', async () => {
    expect(await signInAgain(place)).toEqual({ ok: true, value: undefined });
    expect(go).toHaveBeenCalledWith('/v2/auth/google/start?return=%2F');
    leave();
    expect(takeReturnPlace()).toEqual(place);
    expect(takeReturnPlace()).toBeNull();
  });

  it('lets someone with two providers choose, for the first may be the one they lost', async () => {
    answers.set('GET account', ok({ ...account, providers: ['github', 'google'] }));
    expect(await signInAgain(place)).toEqual({ ok: true, value: undefined });
    expect(go).toHaveBeenCalledWith('/sign-in?again=1&return=%2F');
    leave();
    expect(takeReturnPlace()).toEqual(place);
  });

  it('returns to a page of its own by that page’s address', async () => {
    at('https:', '/join/ABCD');
    await signInAgain();
    expect(go).toHaveBeenCalledWith('/v2/auth/google/start?return=%2Fjoin%2FABCD');
    expect(takeReturnPlace()).toBeNull();
  });

  it('stays here when the account can’t be read', async () => {
    answers.set('GET account', { ok: false, error: 'cloud_unreachable' });
    expect(await signInAgain(place)).toEqual({ ok: false, error: 'cloud_unreachable' });
    expect(go).not.toHaveBeenCalled();
    expect(takeReturnPlace()).toBeNull();
  });

  it('ignores a remembered place it doesn’t know', () => {
    sessionStorage.setItem('conduit.return-place', '{"view":"dashboard","section":"gone"}');
    expect(takeReturnPlace()).toBeNull();
    sessionStorage.setItem('conduit.return-place', 'not json');
    expect(takeReturnPlace()).toBeNull();
  });
});
