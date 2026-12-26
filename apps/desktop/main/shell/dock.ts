import type { MacShellActions, NeedsSurface } from '@conduit/workspace/contracts/mac-shell';
import type { Dock, Menu, MenuItemConstructorOptions } from 'electron';

export interface DockDeps {
  dock: Pick<Dock, 'setBadge' | 'setMenu' | 'bounce'>;
  buildMenu(template: MenuItemConstructorOptions[]): Menu;
  actions: Pick<MacShellActions, 'newWindow' | 'runCommand'>;
  osAttention(): boolean;
}

export interface DockSurface extends NeedsSurface {
  /** One urgent alert: the Mac counterpart of `flashFrame(true)`. */
  alert(): void;
}

export function createDock(deps: DockDeps): DockSurface {
  let disposed = false;
  deps.dock.setMenu(
    deps.buildMenu([
      { label: 'New Window', click: () => deps.actions.newWindow() },
      {
        label: 'New Session',
        click: () => deps.actions.runCommand({ command: 'newSession', byKey: false }),
      },
    ]),
  );
  return {
    setCounts({ needsYou }) {
      if (disposed) return;
      deps.dock.setBadge(needsYou > 0 ? needsYou.toLocaleString() : '');
    },
    alert() {
      // 'informational' bounces once; 'critical' would bounce until the app is opened.
      if (!disposed && deps.osAttention()) deps.dock.bounce('informational');
    },
    dispose() {
      disposed = true;
      deps.dock.setBadge('');
    },
  };
}
