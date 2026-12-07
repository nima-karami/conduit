// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, expect, it, vi } from 'vitest';
import type { MachineView } from '../../src/contracts/machines';
import { DEFAULT_LINKS_VIEW } from '../../src/sidebar-view';
import { type Connection, LinksPanel } from '../../webview/components/links-panel';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

function machine(id: string, name: string, state: MachineView['state']): Connection {
  return {
    kind: 'machine',
    id,
    name,
    machine: {
      machine_id: id,
      machine: name,
      target: name,
      state,
      mode: null,
      os: null,
      arch: null,
      conduit_version: null,
      agents: [],
      sessions: 0,
      last_seen: null,
      survives_logout: null,
    },
  };
}

it('shows an online row first and lets the keyboard open the offline row menu', async () => {
  const root = createRoot(document.body);
  const online = machine('one', 'Zulu', 'up');
  const offline = machine('two', 'Alpha', 'down');
  const open = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(LinksPanel, {
          connections: [offline, online],
          view: DEFAULT_LINKS_VIEW,
          onChangeView: vi.fn(),
          pending: null,
          onAdd: vi.fn(),
          onOpen: open,
          onResume: vi.fn(),
          getMenu: (row) => [{ label: 'Open', onClick: () => open(row) }],
        }),
      ),
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
      'Zulu, connected',
      'Alpha, offline',
    ]);
    expect(rows.map((row) => row.tabIndex)).toEqual([0, -1]);
    await act(async () => {
      rows[0].focus();
      rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(rows[1]);
    await act(async () =>
      rows[1].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }),
      ),
    );
    await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')?.click());
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: offline.id }));
  } finally {
    await act(async () => root.unmount());
  }
});
