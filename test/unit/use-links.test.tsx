// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { NetworkState } from '../../src/contracts/network-state';
import type { ConfirmState } from '../../webview/components/confirm-dialog';
import { useLinks } from '../../webview/use-links';

const fixture = vi.hoisted(() => ({
  move: vi.fn(),
  errors: new Map(),
  state: {
    machineId: 'local',
    selfName: 'Local',
    listening: [],
    links: [],
    pairing: null,
    pendingInvite: null,
    moveAccessGains: { agent: { workshop: ['Sam'] } },
    machines: [],
  } satisfies NetworkState,
}));
vi.mock('../../webview/network-store', () => ({ useNetworkState: () => fixture.state }));
vi.mock('../../webview/machines-store', () => ({ useMachineErrors: () => fixture.errors }));
vi.mock('../../webview/project-announcer', () => ({
  projectAnnouncer: { moveSession: fixture.move },
}));

it('confirms with exactly the host-provided new recipients and moves only after confirmation', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const showConfirm = vi.fn<(state: ConfirmState) => void>();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const text = { session: 'Agent', target: 'Workshop' };
  function Probe() {
    const links = useLinks({
      docs: [],
      dispatchDocs: vi.fn(),
      shownSession: () => '',
      showTab: vi.fn(),
      showConfirm,
      selectAgent: vi.fn(),
      onMessage: vi.fn(),
    });
    return (
      <>
        <button type="button" onClick={() => links.moveSessionToSpace('agent', 'workshop', text)}>
          Gains
        </button>
        <button type="button" onClick={() => links.moveSessionToSpace('other', 'workshop', text)}>
          No gains
        </button>
      </>
    );
  }
  try {
    await act(async () => root.render(<Probe />));
    const [gains, noGains] = [...host.querySelectorAll('button')];
    await act(async () => gains.click());
    expect(fixture.move).not.toHaveBeenCalled();
    expect(showConfirm.mock.calls[0]?.[0].message).toBe('Sam will be able to message it.');
    showConfirm.mock.calls[0][0].onConfirm();
    expect(fixture.move).toHaveBeenCalledWith('agent', 'workshop', text);
    await act(async () => noGains.click());
    expect(fixture.move).toHaveBeenCalledWith('other', 'workshop', text);
    expect(showConfirm).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
