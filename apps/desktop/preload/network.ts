import type { DesktopEvent, DesktopNetwork } from '@conduit/workspace/contracts/desktop-network';
import type { MachineCalls } from '@conduit/workspace/contracts/machine-settings';
import { ipcRenderer } from 'electron';
export function createNetworkBridge(): DesktopNetwork {
  return {
    invoke: (request) => ipcRenderer.invoke('desktop-network', request),
    subscribe(cb) {
      const listen = (_e: Electron.IpcRendererEvent, event: DesktopEvent) => cb(event);
      ipcRenderer.on('desktop-network-event', listen);
      return () => {
        ipcRenderer.off('desktop-network-event', listen);
      };
    },
  };
}

export function createMachineBridge(): MachineCalls {
  return {
    settings: () => ipcRenderer.invoke('desktop-machine', 'settings'),
    change: (change) => ipcRenderer.invoke('desktop-machine', 'change', change),
    update: (version) => ipcRenderer.invoke('desktop-machine', 'update', version),
    setUp: (request) => ipcRenderer.invoke('desktop-machine', 'setUp', request),
  };
}
