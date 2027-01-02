// @vitest-environment jsdom
import '../components/loading-dom.testing';
import type { Account } from '@conduit/protocol/network/cloud-api';
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { AccountPage } from './account';
import { SignOutDialog } from './sign-out-dialog';

const passkey = vi.hoisted(() => ({
  assert: vi.fn(),
  enroll: vi.fn(),
  remove: vi.fn(),
  signInAgain: vi.fn(),
  keepReturnPlace: vi.fn(),
  canUsePasskeys: vi.fn(),
}));
vi.mock('../shell/passkey', () => passkey);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ok = (value: unknown = {}) => ({ ok: true, value });
const no = (error: string) => ({ ok: false, error });
const HOUR = 3_600_000;
const device = (n: number, name: string, ago: number, more: object = {}) => ({
  id: id(n),
  kind: 'client' as const,
  name,
  system: 'linux' as const,
  lastSeen: Date.now() - ago,
  current: false,
  ...more,
});
const account: Account = {
  id: id(1),
  name: 'Alex',
  email: 'alex@example.test',
  providers: ['github'],
  passkeys: [{ id: 'k', name: 'Mac', addedAt: 0 }],
  devices: [
    device(2, 'Chrome', 0, { system: null, current: true }),
    device(3, 'Laptop', 2 * HOUR),
    device(4, 'Workstation', 0, { kind: 'engine' }),
  ],
  owned: [{ id: id(9), name: 'Alex’s network', members: 1 }],
};

let answers: Record<string, unknown>;
let calls: [string, unknown][];
const go = vi.fn();
const signOut = vi.fn();
let root: Root;
let host: HTMLElement;

async function show(node: React.ReactNode = <AccountPage signOut={signOut} />) {
  const call = async (route: string, request?: unknown) => {
    calls.push([route, request]);
    return (await answers[route]) ?? no('not_found');
  };
  const network = {
    ...createSignedOutNetwork(),
    cloud: { call, library: call } as unknown as CloudCaller,
  };
  await act(async () =>
    root.render(<NetworkStoreContext value={network}>{node}</NetworkStoreContext>),
  );
}
const named = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLElement>('button, a')].find(
    (e) => (e.getAttribute('aria-label') ?? e.textContent) === name,
  );
const press = (name: string, within?: ParentNode) =>
  act(async () => {
    const action = named(name, within);
    if (!action) throw new Error(`Missing account action: ${name}`);
    action.click();
  });
const dialog = () => document.querySelector<HTMLElement>('[role=alertdialog]') as HTMLElement;
const alert = () =>
  [...document.querySelectorAll('[role=alert]')].map((e) => e.textContent).join('');
const routes = () => calls.map(([route]) => route);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  answers = { 'GET account': ok(account), 'DELETE devices/:id': ok(), 'DELETE account': ok() };
  calls = [];
  vi.stubGlobal('location', { protocol: 'https:', pathname: '/', assign: go });
  passkey.canUsePasskeys.mockReturnValue(true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('devices', () => {
  it('lists where the person is signed in, marks this one, and leaves machines to Machines', async () => {
    await show();
    const rows = [...host.querySelectorAll('.account__devices li')].map((row) => row.textContent);
    expect(rows).toEqual(['Chromenow', 'Laptop2 hSign out']);
    expect(host.querySelector('.account__devices li[aria-current="true"]')?.textContent).toBe(
      'Chromenow',
    );
  });

  it('signs a device out only after a yes, then lists again', async () => {
    await show();
    await press('Sign out Laptop');
    expect(routes()).not.toContain('DELETE devices/:id');
    answers['GET account'] = ok({ ...account, devices: account.devices.slice(0, 1) });
    await press('Sign out', dialog());
    expect(calls).toContainEqual(['DELETE devices/:id', { params: { id: id(3) } }]);
    expect(host.textContent).not.toContain('Laptop');
  });

  it('keeps the dialog and says why when it didn’t work', async () => {
    answers['DELETE devices/:id'] = no('cloud_unreachable');
    await show();
    await press('Sign out Laptop');
    await press('Sign out', dialog());
    expect(dialog().textContent).toContain('Can’t reach Conduit Cloud.');
    expect(named('Sign out', dialog())).toHaveProperty('disabled', false);
  });
});

describe('ways to sign in', () => {
  it('connects the second provider to this account', async () => {
    await show();
    expect(named('Connect GitHub')).toBeUndefined();
    expect(named('Connect Google')?.getAttribute('href')).toBe(
      '/v2/auth/google/start?connect=1&return=%2F',
    );
  });

  it('adds a passkey and lists it; stopping the prompt says nothing', async () => {
    await show();
    passkey.enroll.mockResolvedValueOnce(no('cancelled'));
    await press('Add passkey');
    expect(alert()).toBe('');
    passkey.enroll.mockResolvedValueOnce(ok(undefined));
    answers['GET account'] = ok({
      ...account,
      passkeys: [...account.passkeys, { id: 'p', name: 'iPhone', addedAt: 0 }],
    });
    await press('Add passkey');
    expect(named('Remove passkey iPhone')).toBeDefined();
  });

  it('tells two passkeys with the same name apart by when they were added', async () => {
    const at = (day: number, hour = 12) => new Date(2026, 5, day, hour).getTime();
    answers['GET account'] = ok({
      ...account,
      passkeys: [
        { id: 'a', name: 'Linux', addedAt: at(1) },
        { id: 'b', name: 'Linux', addedAt: at(2, 9) },
        { id: 'c', name: 'Linux', addedAt: at(2, 15) },
      ],
    });
    await show();
    const names = [...document.querySelectorAll('[aria-label^="Remove passkey"]')].map((one) =>
      one.getAttribute('aria-label'),
    );
    expect(names).toHaveLength(3);
    expect(new Set(names).size).toBe(3);
  });

  it('says when this device has a passkey already', async () => {
    await show();
    passkey.enroll.mockResolvedValue(no('conflict'));
    await press('Add passkey');
    expect(alert()).toBe('This device already has a passkey for your account.');
  });

  it('asks before leaving the page for a fresh sign-in', async () => {
    await show();
    passkey.enroll.mockResolvedValue(no('sign_in_again'));
    await press('Add passkey');
    expect(passkey.signInAgain).not.toHaveBeenCalled();
    passkey.signInAgain.mockResolvedValue(ok(undefined));
    await press('Sign in', dialog());
    expect(passkey.signInAgain).toHaveBeenCalledExactlyOnceWith({
      view: 'settings',
      section: 'account',
    });
  });

  it('removes a passkey after a yes', async () => {
    await show();
    await press('Remove passkey Mac');
    expect(passkey.remove).not.toHaveBeenCalled();
    passkey.remove.mockResolvedValue(ok(undefined));
    await press('Remove', dialog());
    expect(passkey.remove).toHaveBeenCalledWith('k');
    expect(dialog()).toBeNull();
  });

  it('an old sign-in turns the removal into a question about signing in', async () => {
    await show();
    await press('Remove passkey Mac');
    passkey.remove.mockResolvedValue(no('sign_in_again'));
    await press('Remove', dialog());
    expect(dialog().textContent).toContain('Sign in again?');
    expect(document.querySelectorAll('[role=alertdialog]')).toHaveLength(1);
  });

  it('Desktop offers nothing that only a browser can do', async () => {
    passkey.canUsePasskeys.mockReturnValue(false);
    await show();
    for (const name of ['Add passkey', 'Remove passkey Mac', 'Connect Google'])
      expect(named(name), name).toBeUndefined();
  });
});

describe('delete account', () => {
  beforeEach(() => {
    answers['POST account/delete-options'] = ok({ challenge: 'c' });
  });

  it('says what is lost, asks for the passkey, and leaves', async () => {
    await show();
    await press('Delete account');
    expect(dialog().textContent).toContain(
      'Alex’s network and its Library are deleted. Agents keep running on your machines.',
    );
    expect(dialog().querySelector('svg path')?.getAttribute('d')).toMatch(/^M3 4\.5h10/);
    passkey.assert.mockResolvedValueOnce(no('cancelled'));
    await press('Delete', dialog());
    expect(routes()).not.toContain('DELETE account');
    passkey.assert.mockResolvedValueOnce(ok({ id: 'k' }));
    await press('Delete', dialog());
    expect(calls.at(-1)).toEqual(['DELETE account', { body: { assertion: { id: 'k' } } }]);
    expect(go).toHaveBeenCalledWith('/');
  });

  it('without a passkey on the account, deletes on the press', async () => {
    answers['POST account/delete-options'] = ok(null);
    await show();
    await press('Delete account');
    await press('Delete', dialog());
    expect(passkey.assert).not.toHaveBeenCalled();
    expect(calls.at(-1)).toEqual(['DELETE account', { body: {} }]);
  });

  it('names the networks others are in, and can’t delete before they are handed over', async () => {
    answers['GET account'] = ok({
      ...account,
      owned: [...account.owned, { id: id(8), name: 'Studio', members: 3 }],
    });
    await show();
    await press('Delete account');
    expect(dialog().textContent).toContain('Studio');
    expect(dialog().textContent).not.toContain('are deleted');
    expect(named('Delete', dialog())).toBeUndefined();
  });
});

it('says when the account can’t be loaded, and tries again', async () => {
  answers['GET account'] = no('cloud_unreachable');
  await show();
  expect(alert()).toContain('Can’t reach Conduit Cloud.');
  answers['GET account'] = ok(account);
  await press('Try again');
  expect(host.textContent).toContain('Laptop');
});

it('an older answer that comes late doesn’t bring a removed device back', async () => {
  await show();
  let late = (_: unknown) => {};
  passkey.enroll.mockResolvedValue(ok(undefined));
  answers['GET account'] = new Promise((resolve) => {
    late = resolve;
  });
  await press('Add passkey');
  answers['GET account'] = ok({ ...account, devices: account.devices.slice(0, 1) });
  await press('Sign out Laptop');
  await press('Sign out', dialog());
  await act(async () => late(ok(account)));
  expect(host.textContent).not.toContain('Laptop');
});

describe('sign out', () => {
  const close = vi.fn();
  const box = () => document.querySelector<HTMLInputElement>('input[type=checkbox]');

  it('on Desktop, leaves the computer in the network unless the box is ticked', async () => {
    signOut.mockResolvedValue(ok());
    await show(<SignOutDialog computer="Laptop" signOut={signOut} onClose={close} />);
    expect(dialog().textContent).toContain('Also remove Laptop from your network');
    expect(box()?.checked).toBe(false);
    await press('Sign out', dialog());
    expect(signOut).toHaveBeenLastCalledWith(false);
    expect(close).toHaveBeenCalled();
    await show(<SignOutDialog key="again" computer="Laptop" signOut={signOut} onClose={close} />);
    await act(async () => box()?.click());
    await press('Sign out', dialog());
    expect(signOut).toHaveBeenLastCalledWith(true);
  });

  it('a browser has no computer to remove', async () => {
    await show(<SignOutDialog computer={null} signOut={signOut} onClose={close} />);
    expect(box()).toBeNull();
  });

  it('stays open and says why when it didn’t work', async () => {
    signOut.mockResolvedValue(no('cloud_unreachable'));
    await show(<SignOutDialog computer={null} signOut={signOut} onClose={close} />);
    await press('Sign out', dialog());
    expect(close).not.toHaveBeenCalled();
    expect(alert()).toContain('Can’t reach Conduit Cloud.');
  });
});
