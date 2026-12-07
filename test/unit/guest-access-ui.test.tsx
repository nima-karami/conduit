// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { GuestAccessView } from '../../src/contracts/network-state';
import type { GuestNetworkRequest } from '../../src/protocol';
import type { Session } from '../../src/types';
import { accessItems, GuestAccess } from '../../webview/components/guest-access';

const call = vi.fn(async (_request: GuestNetworkRequest) => ({ ok: true }));

it('pins an unchanged displayed name when there is no stored alias', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const session = { id: 's1', name: 'Agent', projectId: undefined } as Session;
  const link = { linkId: 'link', name: 'Sam' };
  const access: GuestAccessView = {
    sessionRows: [],
    spaceLevels: {},
    effectiveLevels: { s1: 'message' },
    guestAttachmentsBlockedAtHome: {},
  };
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <GuestAccess
          link={link}
          access={access}
          run={async (request) => (await call(request)).ok}
          sessions={[session]}
          spaces={[]}
          spaceSort="manual"
          mcp={null}
          disabled={false}
          onConfirm={vi.fn()}
        />,
      ),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Agent"]')?.click(),
    );
    const rename = document.querySelector<HTMLButtonElement>('button[role="menuitem"]');
    expect(rename?.textContent).toContain('Rename for Sam');
    await act(async () => rename?.click());
    const form = host.querySelector('form');
    expect(form?.querySelector('input')?.value).toBe('Agent');
    await act(async () =>
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    expect(call).toHaveBeenCalledWith({
      method: 'shares.setLabel',
      params: { linkId: 'link', sessionId: 's1', label: 'Agent' },
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['none', 'message', 'tasks', 'inherit'] as const)(
  'does not send a change for the current %s level',
  (current) => {
    const change = vi.fn();
    const picked = accessItems(current, change, current === 'inherit').find((item) => item.checked);
    expect(picked).toBeDefined();
    picked?.onClick();
    expect(change).not.toHaveBeenCalled();
  },
);
