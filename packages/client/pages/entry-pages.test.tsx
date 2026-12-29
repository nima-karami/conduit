// @vitest-environment jsdom
import '../components/loading-dom.testing';
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { ConnectPage } from './connect';
import { ContinuePage } from './continue-as';
import { findPage } from './pages';
import { SignInPage } from './sign-in';

// The ground behind a page draws on a canvas, which jsdom lacks. themes/scene-ground.test.tsx has it.
vi.mock('../themes/theme-ground', () => ({ ThemeGround: () => null }));

const id = '00000000-0000-4000-8000-000000000001';
const ok = (value: unknown) => ({ ok: true, value });
const no = (error: string) => ({ ok: false, error });
const account = { name: 'Alex', providers: ['github'], passkeys: [], devices: [], owned: [] };
const withPasskey = { ...account, passkeys: [{ id: 'k', name: 'Mac', addedAt: 0 }] };
const desktop = { name: 'Laptop', system: 'linux', expiresAt: 1, addsMachine: true };

let answers: Record<string, unknown>;
let calls: [string, unknown][];
const go = vi.fn();
const replace = vi.fn();
const get = vi.fn();
let root: Root;
let host: HTMLElement;

function at(address: string) {
  const { pathname, search } = new URL(address, 'https://cloud.example');
  vi.stubGlobal('location', { protocol: 'https:', pathname, search, assign: go, replace });
}
async function show(address: string, Page: React.ComponentType) {
  at(address);
  const call = async (route: string, request?: { body?: unknown }) => {
    calls.push([route, request?.body]);
    const answer = answers[route];
    return (await answer) ?? no('not_found');
  };
  const network = {
    ...createSignedOutNetwork(),
    cloud: { call, library: call } as unknown as CloudCaller,
  };
  await act(async () => {
    root.render(
      <NetworkStoreContext value={network}>
        <Page />
      </NetworkStoreContext>,
    );
  });
}
const control = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('a, button')].find((e) => e.textContent === name);
const press = (name: string) => act(async () => control(name)?.click());
const title = () => host.querySelector('h1')?.textContent;
const alert = () => host.querySelector('[role=alert]')?.textContent;
const routes = () => calls.map(([route]) => route);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  answers = {};
  calls = [];
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', { parseRequestOptionsFromJSON: (o: object) => o });
  vi.stubGlobal('navigator', { userAgent: 'Linux', credentials: { get } });
  get.mockResolvedValue({ toJSON: () => ({ id: 'k' }) });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('finds a page by its address, whatever id is in it', () => {
  expect(findPage('/sign-in')?.path).toBe('/sign-in');
  expect(findPage(`/desktop/${id}`)?.path).toBe('/desktop/:id');
  expect(findPage('/join/KDRT-7PWN')?.path).toBe('/join/:code');
  expect(findPage('/invite/abc')?.path).toBe('/invite/:token');
  for (const other of ['/', '/desktop', '/desktop/', '/join/a/b', '/sign-in/x'])
    expect(findPage(other), other).toBeUndefined();
});

describe('sign in', () => {
  const href = (name: string) => control(name)?.getAttribute('href');

  it('offers three ways, and comes back to the page that asked', async () => {
    await show('/join/KDRT-7PWN', SignInPage);
    expect([...host.querySelectorAll('a, button')].map((e) => e.textContent)).toEqual([
      'Continue with GitHub',
      'Continue with Google',
      'Use a passkey',
    ]);
    expect(href('Continue with GitHub')).toBe('/v2/auth/github/start?return=%2Fjoin%2FKDRT-7PWN');
  });

  it('never returns to an address outside Conduit', async () => {
    await show('/sign-in?return=//evil.example/join/x', SignInPage);
    expect(href('Continue with Google')).toBe('/v2/auth/google/start?return=%2F');
  });

  it('asks for the first provider when the email has an account already', async () => {
    await show('/?prove=github&return=/desktop/abc', SignInPage);
    expect(alert()).toContain('You already have an account');
    expect(control('Continue with Google')).toBeUndefined();
    expect(href('Continue with GitHub')).toContain('%2Fdesktop%2Fabc');
  });

  it('signing in again takes a provider: a passkey doesn’t count as a new sign-in', async () => {
    await show('/sign-in?again=1&return=/', SignInPage);
    expect(control('Use a passkey')).toBeUndefined();
    expect(href('Continue with GitHub')).toBeDefined();
    expect(href('Continue with Google')).toBeDefined();
  });

  it('a passkey signs in; stopping it says nothing', async () => {
    answers = {
      'POST auth/passkey/options': ok({ challenge: 'c' }),
      'POST auth/passkey/verify': ok({ person: id }),
    };
    await show('/sign-in?return=/invite/abc', SignInPage);
    get.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    await press('Use a passkey');
    expect(alert()).toBe('');
    expect(replace).not.toHaveBeenCalled();
    await press('Use a passkey');
    expect(replace).toHaveBeenCalledWith('/invite/abc');
  });

  it('says why a second provider wasn’t connected', async () => {
    await show('/sign-in?error=conflict', SignInPage);
    expect(alert()).toBe('That account already belongs to someone else.');
    await act(async () => root.render(null));
    await show('/sign-in?error=no_access', SignInPage);
    expect(alert()).toBe('Sign in again, then connect it.');
  });

  it('cancelling at the provider is no error; running out of time is', async () => {
    await show('/sign-in?error=cancelled&return=/', SignInPage);
    expect(alert()).toBe('');
    await act(async () => root.render(null));
    await show('/sign-in?error=expired&return=/', SignInPage);
    expect(alert()).toBe('That took too long.');
  });

  it.each([
    ['state', 'That didn’t work.'],
    ['signed_out', 'Sign in again, then connect it.'],
    ['something-new', 'That didn’t work.'],
  ])('says something when the provider sends back %s', async (error, message) => {
    await show(`/sign-in?error=${error}&return=/invite/abc`, SignInPage);
    expect(alert()).toBe(message);
    expect(href('Continue with GitHub')).toContain('%2Finvite%2Fabc');
  });

  it('a refused passkey says so without naming an account', async () => {
    answers = {
      'POST auth/passkey/options': ok({ challenge: 'c' }),
      'POST auth/passkey/verify': { ok: false, error: 'no_access' },
    };
    await show('/sign-in', SignInPage);
    await press('Use a passkey');
    expect(alert()).toBe('That passkey didn’t work.');
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('continue to Desktop', () => {
  beforeEach(() => {
    answers = {
      'GET account': ok(account),
      'GET desktop/:id': ok(desktop),
      'POST desktop/:id/options': ok(null),
      'POST desktop/:id/approve': ok({ code: 'KDRT-7PWN', open: 'conduit://sign-in?id=1' }),
    };
  });

  it('says whose account, then opens Desktop and shows the code', async () => {
    await show(`/desktop/${id}`, ContinuePage);
    expect(title()).toBe('Add Laptop to your network?');
    await press('Continue as Alex');
    expect(go).toHaveBeenCalledWith('conduit://sign-in?id=1');
    expect(title()).toBe('Open Conduit?');
    expect(control('Open Conduit')?.getAttribute('href')).toBe('conduit://sign-in?id=1');
    expect(host.querySelector('output')?.textContent).toBe('KDRT-7PWN');
    expect(get).not.toHaveBeenCalled();
  });

  it('asks for the passkey when the account has one, and approves nothing without it', async () => {
    answers['POST desktop/:id/options'] = ok({ challenge: 'c' });
    await show(`/desktop/${id}`, ContinuePage);
    get.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
    await press('Continue as Alex');
    expect(routes()).not.toContain('POST desktop/:id/approve');
    await press('Continue as Alex');
    expect(calls.at(-1)).toEqual(['POST desktop/:id/approve', { assertion: { id: 'k' } }]);
  });

  it('two presses approve once', async () => {
    let finish = (_: unknown) => {};
    answers['POST desktop/:id/options'] = new Promise((resolve) => {
      finish = resolve;
    });
    await show(`/desktop/${id}`, ContinuePage);
    await press('Continue as Alex');
    await press('Continue as Alex');
    await act(async () => finish(ok(null)));
    expect(routes().filter((route) => route.endsWith('approve'))).toHaveLength(1);
  });

  it('names what stands in the way', async () => {
    answers['POST desktop/:id/approve'] = no('conflict');
    await show(`/desktop/${id}`, ContinuePage);
    await press('Continue as Alex');
    expect(alert()).toContain('Laptop is in someone else’s network');
    expect(control('Continue as Alex')).toHaveProperty('disabled', false);
  });

  it('signed out, asks to sign in first; expired, says so without a retry', async () => {
    answers['GET account'] = no('signed_out');
    await show(`/desktop/${id}`, ContinuePage);
    expect(title()).toBe('Sign in to Conduit');
    await act(async () => root.render(null));
    answers['GET account'] = ok(account);
    answers['GET desktop/:id'] = no('expired');
    await show(`/desktop/${id}`, ContinuePage);
    expect(title()).toBe('This sign-in has expired. Start again in Conduit.');
    expect(control('Try again')).toBeUndefined();
  });

  it('tries again when the Cloud can’t be reached', async () => {
    answers['GET desktop/:id'] = no('cloud_unreachable');
    await show(`/desktop/${id}`, ContinuePage);
    expect(title()).toBe('Can’t reach Conduit Cloud.');
    answers['GET desktop/:id'] = ok(desktop);
    await press('Try again');
    expect(title()).toBe('Add Laptop to your network?');
  });
});

describe('connect a machine', () => {
  const join = (more: object = {}) =>
    ok({
      name: 'Workstation',
      system: 'linux',
      startedAt: Date.now() - 61_000,
      expiresAt: 1,
      from: { address: '203.0.113.9', same: false },
      ...more,
    });
  beforeEach(() => {
    answers = {
      'GET account': ok(withPasskey),
      'GET join/:code': join(),
      'POST join/:code/options': ok({ challenge: 'c' }),
      'POST join/:code/connect': ok({ machine: id }),
      'POST join/:code/refuse': ok({}),
    };
  });

  it('shows what is asking, the code and the warning, then connects with the passkey', async () => {
    await show('/join/KDRT-7PWN', ConnectPage);
    expect(title()).toBe('Connect Workstation?');
    expect(host.textContent).toContain('Linux · 1 minute ago · from 203.0.113.9');
    expect(host.querySelector('output')?.textContent).toBe('KDRT-7PWN');
    expect(host.textContent).toContain('run commands on your other machines');
    await press('Connect');
    expect(calls.at(-1)).toEqual(['POST join/:code/connect', { assertion: { id: 'k' } }]);
    expect(title()).toBe('Workstation is connected');
  });

  it('says when it comes from the reader’s own network, and nothing when it can’t know', async () => {
    answers['GET join/:code'] = join({ from: { address: '203.0.113.9', same: true } });
    await show('/join/KDRT-7PWN', ConnectPage);
    expect(host.textContent).toContain('same network as you');
    await act(async () => root.render(null));
    answers['GET join/:code'] = join({ from: { address: 'unknown', same: false } });
    await show('/join/KDRT-7PWN', ConnectPage);
    expect(host.textContent).toContain('Linux · 1 minute ago');
    expect(host.textContent).not.toContain('unknown');
  });

  it('Cancel tells the machine, so it stops waiting', async () => {
    await show('/join/KDRT-7PWN', ConnectPage);
    await press('Cancel');
    expect(routes()).toContain('POST join/:code/refuse');
    expect(title()).toBe('Nothing was connected');
    expect(control('Open Conduit')).toBeDefined();
  });

  it('a wrong code and too many of them read differently', async () => {
    answers['GET join/:code'] = no('expired');
    await show('/join/AAAA-AAAA', ConnectPage);
    expect(title()).toContain('This code has expired');
    expect(control('Try again')).toBeUndefined();
    await act(async () => root.render(null));
    answers['GET join/:code'] = no('limit');
    await show('/join/AAAA-AAAA', ConnectPage);
    expect(title()).toContain('Too many wrong codes');
    expect(control('Try again')).toBeDefined();
  });
});
