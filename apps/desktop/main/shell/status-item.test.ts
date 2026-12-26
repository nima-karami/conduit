import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Menu, MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { TrayCounts } from '../../../../packages/workspace/contracts/tray-protocol';
import { createStatusItem, type StatusItemDeps } from './status-item';

const counts = (over: Partial<TrayCounts> = {}): TrayCounts => ({
  running: 2,
  needsYou: 0,
  health: 'ready',
  stopping: null,
  ...over,
});

function setup(confirm: StatusItemDeps['confirm'] = async () => true) {
  const trays: {
    title: string;
    tooltip: string;
    menu: MenuItemConstructorOptions[];
    menusSet: number;
    destroyed: boolean;
  }[] = [];
  const templates = new Map<Menu, MenuItemConstructorOptions[]>();
  const actions = {
    openConduit: vi.fn(),
    runCommand: vi.fn(),
    stopAllAgents: vi.fn(),
    quit: vi.fn(),
  };
  const onError = vi.fn();
  const item = createStatusItem({
    createTray: () => {
      const tray = {
        title: '',
        tooltip: '',
        menu: [] as MenuItemConstructorOptions[],
        menusSet: 0,
        destroyed: false,
      };
      trays.push(tray);
      return {
        setTitle: (text) => {
          tray.title = text;
        },
        setToolTip: (text) => {
          tray.tooltip = text;
        },
        setContextMenu: (menu) => {
          tray.menusSet += 1;
          tray.menu = (menu && templates.get(menu)) ?? [];
        },
        destroy: () => {
          tray.destroyed = true;
        },
      };
    },
    buildMenu: (template) => {
      const menu = {} as Menu;
      templates.set(menu, template);
      return menu;
    },
    confirm,
    onError,
    actions,
    profileLabel: null,
  });
  const live = () => trays.filter((t) => !t.destroyed);
  const row = (label: string) => live()[0]?.menu.find((m) => m.label === label);
  const click = (label: string) => {
    const entry = row(label);
    if (!entry?.click) throw new Error(`no clickable ${label}`);
    (entry.click as () => void)();
  };
  return { item, trays, live, row, click, actions, onError };
}

describe('status item (mac-app spec §5)', () => {
  it('appears only once enabled, never twice, and goes away when the setting is turned off', () => {
    const s = setup();
    s.item.setCounts(counts());
    expect(s.trays).toHaveLength(0);
    s.item.setEnabled(true);
    s.item.setEnabled(true);
    expect(s.trays).toHaveLength(1);
    s.item.setEnabled(false);
    expect(s.live()).toHaveLength(0);
    s.item.setCounts(counts({ needsYou: 4 }));
    s.item.setEnabled(true);
    expect(s.live()).toHaveLength(1);
    expect(s.live()[0]?.title).toBe('4');
  });

  it('is gone after dispose and cannot come back', () => {
    const s = setup();
    s.item.setEnabled(true);
    expect(s.live()).toHaveLength(1);
    s.item.dispose();
    s.item.setEnabled(true);
    s.item.setCounts(counts());
    expect(s.live()).toHaveLength(0);
  });

  it('shows the needs-you count beside the icon only above zero, and both counts in the tooltip', () => {
    const s = setup();
    s.item.setEnabled(true);
    s.item.setCounts(counts({ needsYou: 3 }));
    expect(s.live()[0]?.title).toBe('3');
    expect(s.live()[0]?.tooltip).toBe('Conduit — 2 agents running, 3 need you');
    s.item.setCounts(counts());
    expect(s.live()[0]?.title).toBe('');
    expect(s.live()[0]?.tooltip).toBe('Conduit — 2 agents running');
  });

  it('stays present with nothing running, unlike the Windows tray icon', () => {
    const s = setup();
    s.item.setEnabled(true);
    s.item.setCounts(counts({ running: 0 }));
    expect(s.live()).toHaveLength(1);
    expect(s.row('0 agents running')?.enabled).toBe(false);
    expect(s.row('Stop All Agents…')?.enabled).toBe(false);
  });

  it('lists the counts, Open Conduit, Stop All Agents…, Settings… and Quit', () => {
    const s = setup();
    s.item.setEnabled(true);
    s.item.setCounts(counts({ needsYou: 1 }));
    expect(s.live()[0]?.menu.map((m) => m.label ?? m.type)).toEqual([
      '2 agents running',
      '1 needs you',
      'separator',
      'Open Conduit',
      'Stop All Agents…',
      'separator',
      'Settings…',
      'Quit Conduit',
    ]);
    s.click('Open Conduit');
    expect(s.actions.openConduit).toHaveBeenCalledTimes(1);
    s.click('Settings…');
    expect(s.actions.runCommand).toHaveBeenCalledWith({ command: 'openSettings', byKey: false });
    s.click('Quit Conduit');
    expect(s.actions.quit).toHaveBeenCalledTimes(1);
  });

  it('stops the agents only after the confirmation, which names the current counts', async () => {
    const confirm = vi.fn(async () => false);
    const s = setup(confirm);
    s.item.setEnabled(true);
    s.item.setCounts(counts({ running: 1, needsYou: 1 }));
    s.click('Stop All Agents…');
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining('1 agent is running') }),
    );
    await Promise.resolve();
    expect(s.actions.stopAllAgents).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    s.click('Stop All Agents…');
    await vi.waitFor(() => expect(s.actions.stopAllAgents).toHaveBeenCalledTimes(1));
  });

  it('asks once while a confirmation is open', async () => {
    let answer: (ok: boolean) => void = () => {};
    const confirm = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    const s = setup(confirm);
    s.item.setEnabled(true);
    s.item.setCounts(counts());
    s.click('Stop All Agents…');
    s.click('Stop All Agents…');
    expect(confirm).toHaveBeenCalledTimes(1);
    answer(true);
    await vi.waitFor(() => expect(s.actions.stopAllAgents).toHaveBeenCalledTimes(1));
  });

  it('reports a confirmation that could not be shown, stops nothing, and can ask again', async () => {
    const failure = new Error('no dialog');
    const confirm = vi.fn(async () => true).mockRejectedValueOnce(failure);
    const s = setup(confirm);
    s.item.setEnabled(true);
    s.item.setCounts(counts());
    s.click('Stop All Agents…');
    await vi.waitFor(() => expect(s.onError).toHaveBeenCalledExactlyOnceWith(failure));
    expect(s.actions.stopAllAgents).not.toHaveBeenCalled();
    s.click('Stop All Agents…');
    await vi.waitFor(() => expect(s.actions.stopAllAgents).toHaveBeenCalledTimes(1));
  });

  it('leaves the menu alone when nothing it shows has changed', () => {
    const s = setup();
    s.item.setEnabled(true);
    s.item.setCounts(counts({ needsYou: 1 }));
    const before = s.live()[0]?.menusSet;
    s.item.setCounts(counts({ needsYou: 1 }));
    expect(s.live()[0]?.menusSet).toBe(before);
    s.item.setCounts(counts({ needsYou: 2 }));
    expect(s.live()[0]?.menusSet).toBe((before ?? 0) + 1);
    s.item.setEnabled(false);
    s.item.setEnabled(true);
    expect(s.row('2 need you')).toBeDefined();
  });

  it('disables Stop while the agents are stopping', () => {
    const s = setup();
    s.item.setEnabled(true);
    s.item.setCounts(counts({ stopping: 'stopAll' }));
    expect(s.row('Stopping agents…')?.enabled).toBe(false);
    expect(s.row('Stop All Agents…')?.enabled).toBe(false);
  });

  it('ships the template icon at 18 and 36 px', () => {
    const width = (name: string) =>
      readFileSync(join(__dirname, '../../assets/mac', name)).readUInt32BE(16);
    expect(width('statusTemplate.png')).toBe(18);
    expect(width('statusTemplate@2x.png')).toBe(36);
  });
});
