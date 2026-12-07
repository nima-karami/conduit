// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { GuestAccessView } from '../../src/contracts/network-state';
import type { GuestNetworkRequest, GuestNetworkResult } from '../../src/protocol';
import type { Project, Session } from '../../src/types';
import type { ConfirmState } from '../../webview/components/confirm-dialog';
import { accessItems, GuestAccess } from '../../webview/components/guest-access';

const call = vi.fn(
  async (_request: GuestNetworkRequest): Promise<GuestNetworkResult> => ({ ok: true }),
);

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
          run={call}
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
  'sends a change for the current %s level',
  (current) => {
    const change = vi.fn();
    const picked = accessItems(current, change, current === 'inherit').find((item) => item.checked);
    expect(picked).toBeDefined();
    picked?.onClick();
    expect(change).toHaveBeenCalledWith(current);
  },
);

it.each([
  { shown: 'tasks', label: 'Can give tasks', pick: 'Can message', level: 'message', confirm: true },
  { shown: 'none', label: 'No access', pick: 'No access', level: 'none', confirm: false },
] as const)(
  'asks the host to apply $pick when the displayed space level is $shown',
  async ({ shown, label, pick, level, confirm }) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const run = vi.fn(
      async (_request: GuestNetworkRequest): Promise<GuestNetworkResult> => ({
        ok: true,
      }),
    );
    if (confirm)
      run.mockResolvedValueOnce({
        ok: false,
        reason: 'needs_confirmation',
        message: 'Confirm access',
      });
    const onConfirm = vi.fn((_state: ConfirmState) => {});
    const space = { id: 'space', name: 'Work', order: 0 } as Project;
    const session = { id: 's1', name: 'Shared', projectId: space.id } as Session;
    const privateSession = { id: 's2', name: 'Private', projectId: space.id } as Session;
    try {
      await act(async () =>
        root.render(
          <GuestAccess
            link={{ linkId: 'link', name: 'Sam' }}
            access={{
              sessionRows: [{ sessionId: session.id, level: 'message', label: null }],
              spaceLevels: shown === 'tasks' ? { [space.id]: shown } : {},
              effectiveLevels: { [session.id]: 'message' },
              guestAttachmentsBlockedAtHome: {},
            }}
            run={run}
            sessions={[session, privateSession]}
            spaces={[space]}
            spaceSort="manual"
            mcp={null}
            disabled={false}
            onConfirm={onConfirm}
          />,
        ),
      );
      if (!confirm) expect(host.textContent).toContain('1 of 2');
      const trigger = host.querySelector<HTMLButtonElement>(
        `button[aria-label="Access to Work: ${label}"]`,
      );
      expect(trigger).not.toBeNull();
      await act(async () => trigger?.click());
      const choice = [
        ...document.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]'),
      ].find((item) => item.textContent?.startsWith(pick));
      expect(choice).toBeDefined();
      await act(async () => choice?.click());
      const request = {
        method: 'shares.setSpaceLevel',
        params: { linkId: 'link', spaceId: space.id, level, confirmed: false },
      };
      expect(run).toHaveBeenCalledExactlyOnceWith(request);
      if (confirm) {
        expect(onConfirm).toHaveBeenCalledOnce();
        await act(async () => onConfirm.mock.calls[0]?.[0].onConfirm());
        expect(run).toHaveBeenLastCalledWith({
          ...request,
          params: { ...request.params, confirmed: true },
        });
      } else {
        expect(onConfirm).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);
