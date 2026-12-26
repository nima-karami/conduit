import type { MacShellActions, NeedsSurface } from '@conduit/workspace/contracts/mac-shell';
import type { TrayCounts, TrayItem, TrayView } from '@conduit/workspace/contracts/tray-protocol';
import { TRAY_PRODUCT } from '@conduit/workspace/tray-strings';
import { trayView } from '@conduit/workspace/tray-view';
import type { Menu, MenuItemConstructorOptions, Tray } from 'electron';

// Mac menus use title case (mac-app spec §5), so only the facts come from TRAY_STRINGS.
const ACTION_LABELS = { open: 'Open Conduit', stopAll: 'Stop All Agents…' } as const;

export interface StatusItemDeps {
  createTray(): Pick<Tray, 'setToolTip' | 'setTitle' | 'setContextMenu' | 'destroy'>;
  buildMenu(template: MenuItemConstructorOptions[]): Menu;
  confirm(copy: TrayView['confirm']): Promise<boolean>;
  /** The confirmation could not be shown; no agent was stopped. */
  onError(error: unknown): void;
  actions: Pick<MacShellActions, 'openConduit' | 'runCommand' | 'stopAllAgents' | 'quit'>;
  /** From `profileLabelOf`: null for the default profile. */
  profileLabel: string | null;
}

export interface StatusItem extends NeedsSurface {
  setEnabled(enabled: boolean): void;
}

export function createStatusItem(deps: StatusItemDeps): StatusItem {
  let tray: ReturnType<StatusItemDeps['createTray']> | null = null;
  let counts: TrayCounts | null = null;
  let disposed = false;
  let confirming = false;
  let shown: string | null = null;

  const view = (): TrayView =>
    trayView({
      phase: { phase: 'serving' },
      source: counts ? { source: 'server', counts } : { source: 'none' },
      profileLabel: deps.profileLabel,
    });

  const stopAll = async () => {
    if (confirming) return;
    confirming = true;
    try {
      if (await deps.confirm(view().confirm)) deps.actions.stopAllAgents();
    } catch (error) {
      deps.onError(error);
    } finally {
      confirming = false;
    }
  };

  const menuItem = (item: TrayItem): MenuItemConstructorOptions => {
    if (item.kind === 'separator') return { type: 'separator' };
    if (item.kind === 'label') return { label: item.text, enabled: false };
    if (item.id === 'open')
      return { label: ACTION_LABELS.open, click: () => deps.actions.openConduit() };
    return {
      label: ACTION_LABELS.stopAll,
      // The Windows icon hides with nothing running; this one stays, so the item is disabled instead.
      enabled: item.enabled && (counts?.running ?? 0) > 0,
      click: () => void stopAll(),
    };
  };

  const render = () => {
    if (!tray) return;
    const { tooltip, items } = view();
    // Replacing a native menu can close it while the user has it open.
    const next = JSON.stringify({ tooltip, items });
    if (next === shown) return;
    shown = next;
    const needsYou = counts?.needsYou ?? 0;
    tray.setTitle(needsYou > 0 ? needsYou.toLocaleString() : '', {
      fontType: 'monospacedDigit',
    });
    tray.setToolTip(tooltip);
    tray.setContextMenu(
      deps.buildMenu([
        ...items.map(menuItem),
        { type: 'separator' },
        {
          label: 'Settings…',
          click: () => deps.actions.runCommand({ command: 'openSettings', byKey: false }),
        },
        { label: `Quit ${TRAY_PRODUCT}`, click: () => deps.actions.quit() },
      ]),
    );
  };

  const hide = () => {
    tray?.destroy();
    tray = null;
    shown = null;
  };

  return {
    setCounts(next) {
      counts = next;
      render();
    },
    setEnabled(enabled) {
      if (!enabled) hide();
      else if (!tray && !disposed) {
        tray = deps.createTray();
        render();
      }
    },
    dispose() {
      disposed = true;
      hide();
    },
  };
}
