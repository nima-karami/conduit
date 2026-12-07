// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { NetworkPairingView } from '../../src/contracts/network-state';
import type { GuestNetworkResult } from '../../src/protocol';
import { GuestPairingDialog } from '../../webview/components/guest-pairing-dialog';

const fixture = vi.hoisted(() => ({
  call: vi.fn<() => Promise<GuestNetworkResult>>(),
  state: {
    pendingInvite: null as NetworkPairingView | null,
    pairing: null as NetworkPairingView | null,
  },
  pending: {
    pairingId: 'waiting',
    trust: 'guest',
    role: 'opener',
    state: 'showing-code',
    code: ['ant', 'bat', 'cat'],
    expiresAt: null,
    fingerprint: null,
    peerName: null,
    peerMachineId: null,
  } satisfies NetworkPairingView,
}));
vi.mock('../../webview/network-store', () => ({
  guestNetworkCall: fixture.call,
  useNetworkState: () => fixture.state,
}));

it('explains that an outgoing invite must be cancelled before joining', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const close = vi.fn();
  fixture.state = { pendingInvite: fixture.pending, pairing: fixture.pending };
  fixture.call.mockReset().mockImplementationOnce(async () => {
    fixture.state = { pendingInvite: null, pairing: null };
    return { ok: true };
  });
  try {
    await act(async () =>
      root.render(<GuestPairingDialog mode="join" onClose={close} onLinked={vi.fn()} />),
    );
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain(
      'You have an invite waiting.',
    );
    const cancel = [...(dialog?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Cancel invite',
    );
    expect(cancel).toBeDefined();
    await act(async () => cancel?.click());
    expect(fixture.call).toHaveBeenCalledWith({
      method: 'pairing.cancel',
      params: { pairingId: 'waiting' },
    });
    expect(dialog?.querySelector('[role="alert"]')).toBeNull();
    expect(
      [...(dialog?.querySelectorAll('button') ?? [])].find(
        (button) => button.textContent === 'Join',
      )?.disabled,
    ).toBe(false);
    expect(close).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('follows the early pairing id through compare words after the request timeout', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  fixture.state = { pendingInvite: null, pairing: null };
  fixture.call.mockReset().mockResolvedValueOnce({ ok: true, pairingId: 'join' });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = () =>
    root.render(<GuestPairingDialog mode="join" onClose={vi.fn()} onLinked={vi.fn()} />);
  try {
    await act(async () => render());
    const textarea = document.querySelector('textarea');
    expect(textarea).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        textarea,
        'Conduit invite\nlocalhost:47390\nable apple art',
      );
      textarea?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () =>
      document
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    expect(fixture.call).toHaveBeenCalledWith({
      method: 'pairing.join',
      params: {
        addresses: [{ linkAddress: 'localhost:47390', pairingAddress: 'localhost:47391' }],
        code: 'able apple art',
        expectedTrust: 'guest',
      },
    });
    await act(async () => vi.advanceTimersByTimeAsync(16_000));
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Connecting…');
    fixture.state = {
      pendingInvite: null,
      pairing: {
        ...fixture.pending,
        pairingId: 'join',
        role: 'joiner',
        state: 'confirm',
        peerName: 'Sam',
        fingerprintWords: ['able', 'apple', 'art'],
      },
    };
    await act(async () => render());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'Sam invited you as a guest.',
    );
    expect(document.activeElement).toBe(document.querySelector('input'));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});

it.each([
  {
    paste: 'Incomplete invite',
    message: 'Paste the whole message.',
    submit: 'Join',
  },
  {
    paste: 'Conduit invite\nlocalhost:47390\nable apple art',
    message: 'Could not reach the other person.',
    submit: 'Retry',
  },
])('offers $submit after a failed submission', async ({ paste, message, submit }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.state = { pendingInvite: null, pairing: null };
  fixture.call.mockReset().mockResolvedValueOnce({ ok: false, message });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(<GuestPairingDialog mode="join" onClose={vi.fn()} onLinked={vi.fn()} />),
    );
    const dialog = document.querySelector('[role="dialog"]');
    const textarea = dialog?.querySelector('textarea');
    expect(textarea).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        textarea,
        paste,
      );
      textarea?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () =>
      dialog
        ?.querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(dialog?.querySelector('button[type="submit"]')?.textContent).toBe(submit);
    expect(fixture.call).toHaveBeenCalledTimes(submit === 'Retry' ? 1 : 0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
