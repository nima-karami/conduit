import type { Menu, MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { TrayCounts } from '../../../../packages/workspace/contracts/tray-protocol';
import { createDock } from './dock';

const counts = (needsYou: number): TrayCounts => ({
  running: 1,
  needsYou,
  health: 'ready',
  stopping: null,
});

function setup() {
  const attention = { on: true };
  const dock = { setBadge: vi.fn(), setMenu: vi.fn(), bounce: vi.fn(() => 1) };
  const actions = { newWindow: vi.fn(), runCommand: vi.fn() };
  let template: MenuItemConstructorOptions[] = [];
  const surface = createDock({
    dock,
    buildMenu: (t) => {
      template = t;
      return {} as Menu;
    },
    actions,
    osAttention: () => attention.on,
  });
  return { surface, dock, actions, attention, menu: () => template };
}

describe('Dock (mac-app spec §3)', () => {
  it('badges the needs-you count and clears at zero and on dispose', () => {
    const { surface, dock } = setup();
    surface.setCounts(counts(3));
    expect(dock.setBadge).toHaveBeenLastCalledWith('3');
    surface.setCounts(counts(0));
    expect(dock.setBadge).toHaveBeenLastCalledWith('');
    surface.setCounts(counts(2));
    surface.dispose();
    expect(dock.setBadge).toHaveBeenLastCalledWith('');
    const calls = dock.setBadge.mock.calls.length;
    surface.setCounts(counts(5));
    expect(dock.setBadge).toHaveBeenCalledTimes(calls);
  });

  it('offers New Window and New Session', () => {
    const { dock, actions, menu } = setup();
    expect(dock.setMenu).toHaveBeenCalledTimes(1);
    expect(menu().map((m) => m.label)).toEqual(['New Window', 'New Session']);
    for (const entry of menu()) (entry.click as () => void)();
    expect(actions.newWindow).toHaveBeenCalledTimes(1);
    expect(actions.runCommand).toHaveBeenCalledWith({ command: 'newSession', byKey: false });
  });

  it('bounces once per alert, only while the setting is on', () => {
    const { surface, dock, attention } = setup();
    surface.alert();
    expect(dock.bounce).toHaveBeenCalledExactlyOnceWith('informational');
    attention.on = false;
    surface.alert();
    expect(dock.bounce).toHaveBeenCalledTimes(1);
  });
});
