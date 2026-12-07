// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { RemotePolicyUi } from '../../src/conduit-mcp/ui-types';
import type { NetworkLinkView } from '../../src/contracts/network-state';
import { MachineCapabilities } from '../../webview/components/link-page';
import { OwnMachinePermissions } from '../../webview/components/own-machine-permissions';
import type { ConduitMcpApi } from '../../webview/use-conduit-mcp';

it('edits the receiver assignment with its token and preserves its exceptions', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const assignment = { profileId: 'worker', exceptions: [], onScreenOnly: false };
  const remote = {
    machineId: 'm-1',
    name: 'Studio',
    rev: 2,
    status: 'applied',
    grants: [],
    policy: {
      editToken: 'token-2',
      assignments: [{ point: { kind: 'default' }, assignment }],
      profiles: [
        { id: 'worker', name: 'Worker' },
        { id: 'lead', name: 'Lead' },
      ],
    },
  } as unknown as RemotePolicyUi;
  const link = {
    machineId: 'm-1',
    name: 'Studio',
    state: 'up',
    capabilities: { messaging: true, monitor: false, drive: false },
  } as NetworkLinkView;
  const remoteEdit = vi.fn(async () => ({ ok: true as const }));
  const mcp = { remoteEdit } as unknown as ConduitMcpApi;
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <OwnMachinePermissions link={link} remote={remote} mcp={mcp} sshController={false} />,
    ),
  );
  expect(host.textContent).toContain('MessagingOn');
  expect(host.textContent).toContain('MonitorOff');
  const select = host.querySelector('select');
  if (!select) throw new Error('missing profile selector');
  await act(async () => {
    select.value = 'lead';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(remoteEdit).toHaveBeenCalledWith('m-1', 'token-2', {
    kind: 'assignment',
    point: { kind: 'default' },
    assignment: { ...assignment, profileId: 'lead' },
  });
  await act(async () => root.unmount());
});

it('sends the displayed link token and reports a conflict', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const link = {
    machineId: 'm-00000001',
    name: 'Studio',
    state: 'up',
    editToken: 'displayed-token',
    capabilities: { messaging: true, monitor: false, drive: false },
  } as NetworkLinkView;
  const host = document.createElement('div');
  const root = createRoot(host);
  const bridge = await import('../../webview/network-store');
  const request = vi.spyOn(bridge, 'setLinkCapability').mockResolvedValue('conflict');
  await act(async () =>
    root.render(
      <OwnMachinePermissions
        link={link}
        remote={null}
        mcp={{} as ConduitMcpApi}
        sshController={false}
      />,
    ),
  );
  const button = host.querySelector<HTMLButtonElement>('[aria-label="monitor for Studio"]');
  if (!button) throw new Error('missing capability control');
  await act(async () => button.click());
  expect(request).toHaveBeenCalledWith('m-00000001', 'monitor', true, 'displayed-token');
  expect(host.textContent).toContain('This link changed');
  await act(async () => root.unmount());
  request.mockRestore();
});

it.each([
  { grant: true, label: 'On' },
  { grant: false, label: 'Off' },
  { grant: null, label: 'Unknown' },
])(
  'shows the same SSH Drive grant in Settings and on the machine page ($label)',
  async ({ grant, label }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const link = {
      machineId: 'm-1',
      name: 'Studio',
      state: 'up',
      transport: 'ssh',
      capabilities: { messaging: true, monitor: false, drive: grant !== true },
      peerCapabilities: grant === null ? null : { messaging: true, monitor: false, drive: grant },
    } as NetworkLinkView;
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <>
            <OwnMachinePermissions
              link={link}
              remote={null}
              mcp={{} as ConduitMcpApi}
              sshController
            />
            <MachineCapabilities link={link} />
          </>,
        ),
      );
      const settings = host.querySelector<HTMLButtonElement>('[aria-label="drive for Studio"]');
      const page = host.querySelector<HTMLButtonElement>('[aria-label="Type into its sessions"]');
      expect(settings?.textContent).toBe(label);
      expect(settings?.disabled).toBe(true);
      expect(page?.disabled).toBe(true);
      expect(page?.getAttribute('aria-checked')).toBe(String(grant === true));
      expect(settings?.getAttribute('aria-pressed')).toBe(grant === null ? null : String(grant));
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
