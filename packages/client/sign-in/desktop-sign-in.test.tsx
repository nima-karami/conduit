// @vitest-environment jsdom
import type { DesktopStatus } from '@conduit/workspace/contracts/desktop-network';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type DesktopAccount, DesktopSignIn } from './desktop-sign-in';

let status: DesktopStatus | null;
let tell: () => void;
let root: Root;
let host: HTMLElement;
const ok = { ok: true as const, value: true };
const account = {
  status: () => status,
  subscribe: (cb: () => void) => {
    tell = cb;
    return () => {};
  },
  start: vi.fn(),
  cancel: vi.fn(),
  code: vi.fn(),
} satisfies DesktopAccount;
const base: DesktopStatus = {
  state: 'signed-out',
  origin: 'https://cloud.example',
  connection: 'offline',
  machine: null,
  registered: false,
  failure: null,
};
const become = (next: Partial<DesktopStatus>) =>
  act(async () => {
    status = { ...base, ...next };
    tell();
  });
const button = (name: string) =>
  [...host.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  );
const alert = () => host.querySelector('[role=alert]')?.textContent;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  status = base;
  for (const call of [account.start, account.cancel, account.code]) call.mockResolvedValue(ok);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(<DesktopSignIn account={account} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
});

it('starts in the browser, and signed in there is nothing to show', async () => {
  await act(async () => button('Sign in')?.click());
  expect(account.start).toHaveBeenCalledTimes(1);
  await become({ state: 'signed-in' });
  expect(host.textContent).toBe('');
});

it('while the browser is open, takes the code from its page or gives up', async () => {
  await become({ state: 'waiting' });
  expect(button('Sign in')).toBeUndefined();
  const field = host.querySelector('input') as HTMLInputElement;
  expect(field.getAttribute('aria-label')).toBe('Code from the browser');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      field,
      ' KDRT-7PWN ',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => field.form?.requestSubmit());
  expect(account.code).toHaveBeenCalledWith('KDRT-7PWN');
  await act(async () => button('Cancel')?.click());
  expect(account.cancel).toHaveBeenCalledTimes(1);
});

it('says a wrong code is wrong and keeps the field', async () => {
  await become({ state: 'waiting' });
  account.code.mockResolvedValue({ ok: false, error: 'invalid' });
  await act(async () => host.querySelector('form')?.requestSubmit());
  expect(account.code).not.toHaveBeenCalled();
  const field = host.querySelector('input') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'AAAA');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => host.querySelector('form')?.requestSubmit());
  expect(alert()).toBe('That code isn’t right.');
  expect(host.querySelector('input')).not.toBeNull();
});

it('can’t be pressed twice while it starts or finishes', async () => {
  for (const state of ['starting', 'finishing', 'signing-out'] as const) {
    await become({ state });
    expect(button('Sign in')?.disabled, state).toBe(true);
  }
});

it('says why it failed, and can be tried again', async () => {
  await become({ failure: 'cloud_unreachable' });
  expect(alert()).toBe('Can’t reach Conduit Cloud.');
  await become({ failure: 'conflict' });
  expect(alert()).toBe('This computer is in someone else’s network. They have to remove it first.');
  expect(button('Sign in')?.disabled).toBe(false);
});
