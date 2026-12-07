// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { NetworkPairingView } from '../../src/contracts/network-state';
import { GuestPairingDialog } from '../../webview/components/guest-pairing-dialog';

const fixture = vi.hoisted(() => ({
  call: vi.fn(async () => ({ ok: true })),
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
  useNetworkState: () => ({ pendingInvite: fixture.pending, pairing: fixture.pending }),
}));

it('explains that an outgoing invite must be cancelled before joining', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const close = vi.fn();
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
