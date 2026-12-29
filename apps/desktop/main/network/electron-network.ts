import path from 'node:path';
import type { CloudCallerHooks } from '@conduit/protocol/network/cloud-caller';
import { connectNetworkPeer } from '@conduit/protocol/network/connect-peer';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { cloudOrigin } from '@conduit/workspace/cloud-origin';
import {
  type LibraryCopyCalls,
  type LibraryMachineCalls,
  libraryCopyRequests,
  libraryMachineRequests,
} from '@conduit/workspace/contracts/client-host';
import type { DesktopRequest } from '@conduit/workspace/contracts/desktop-network';
import { isConfigOp } from '@conduit/workspace/contracts/machine-config';
import { isPermissionOp } from '@conduit/workspace/contracts/machine-permissions';
import { machineChange, machineSetUp } from '@conduit/workspace/contracts/machine-settings';
import {
  app,
  type BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
  shell,
  type WebContents,
} from 'electron';
import type { createServerCalls } from '../engine/server-calls';
import type { createWorkbenchClient } from '../engine/workbench-client';
import { isAppIndexUrl } from '../workbench/app-navigation';
import { installFileDownloads } from '../workbench/file-downloads';
import type { createDesktopLocalhost } from '../workbench/remote-localhost';
import type { createDesktopRemotePreviews } from '../workbench/remote-preview';
import { confirmAccountAction } from './account-dialogs';
import { createDesktopKeys, secureStorage } from './desktop-keys';
import { createDesktopNetwork } from './index';
import { createWindowNetwork } from './window-network';

type Options = {
  /** Required, since `main.ts` has no unit test: leaving it out must not compile. */
  cloudHooks: CloudCallerHooks;
  onAccessRequests?(count: number): void;
  onLibraryApprovals?(count: number): void;
  agents?: Parameters<typeof createDesktopNetwork>[0]['agents'];
  workbench: Pick<ReturnType<typeof createWorkbenchClient>, 'call'>;
  update(version: string, windowId: number): NetworkResult<void>;
  call: ReturnType<typeof createServerCalls>['call'];
  userData: string;
  indexUrl: string;
  windows: Map<number, BrowserWindow>;
  focus: () => BrowserWindow | undefined;
  previews: ReturnType<typeof createDesktopRemotePreviews>;
  localhost: ReturnType<typeof createDesktopLocalhost>;
  downloadFailed: (error: unknown) => void;
};
export function installDesktopNetwork({
  cloudHooks,
  onAccessRequests,
  onLibraryApprovals,
  agents,
  workbench,
  update,
  call,
  userData,
  indexUrl,
  windows,
  focus,
  previews,
  localhost,
  downloadFailed,
}: Options) {
  const origin = cloudOrigin(process.env);
  const clients = new Map<WebContents, ReturnType<typeof createWindowNetwork>>();
  const system = process.platform;
  const storage = () => secureStorage(safeStorage);
  const network =
    origin && (system === 'linux' || system === 'darwin' || system === 'win32')
      ? createDesktopNetwork({
          ...(onAccessRequests ? { onAccessRequests } : {}),
          ...(onLibraryApprovals ? { onLibraryApprovals } : {}),
          ...(agents ? { agents } : {}),
          origin,
          cloudHooks,
          version: app.getVersion(),
          system,
          removalFile: path.join(userData, 'network-removal'),
          keys: createDesktopKeys({ storage, file: path.join(userData, 'network-device') }),
          connect: connectNetworkPeer,
          async onRemovalFailed() {
            await dialog.showMessageBox({
              type: 'warning',
              message:
                'This computer may stay listed in your network. You can remove it in Machines.',
            });
          },
          onSignOutRemainder(remaining) {
            const names = remaining.map((item) => (item === 'keys' ? 'sign-in keys' : item));
            void dialog.showMessageBox({
              type: 'warning',
              message: `${remaining.includes('keys') ? 'Still signed in. ' : 'Signed out. '}Conduit couldn’t remove ${names.join(', ')}.`,
            });
          },
          onRemovalPending(cancel, signal) {
            void dialog
              .showMessageBox({
                type: 'info',
                signal,
                message: cancel
                  ? 'This computer will be removed when it is back online.'
                  : 'Waiting for the Cloud to confirm removal of this computer.',
                buttons: cancel ? ['Keep pending', 'Cancel removal'] : ['OK'],
                cancelId: 0,
              })
              .then(async ({ response }) => {
                if (response === 1) await cancel?.();
              });
          },
          onConnectionLimit(retry) {
            void dialog
              .showMessageBox({
                type: 'warning',
                message: 'This device has too many connections.',
                detail:
                  'Close another connection to make room. Conduit will retry every 30 seconds.',
                buttons: ['Try again', 'Retry in background'],
                cancelId: 1,
              })
              .then(({ response }) => {
                if (response === 0) retry();
              });
          },
          engine: {
            'network.state': (params) => call('network.state', params ?? {}),
            'network.adopt': (params) => call('network.adopt', params),
            'network.join': (params) => call('network.join', params),
            'network.leave': (params) => call('network.leave', params ?? {}),
            'network.acknowledgeRemovalWarning': (params) =>
              call('network.acknowledgeRemovalWarning', params),
          },
          open: (url) => shell.openExternal(url),
          register: (scheme) =>
            app.isPackaged &&
            process.env.CONDUIT_E2E !== '1' &&
            app.setAsDefaultProtocolClient(scheme),
          focus() {
            const target = focus() ?? windows.values().next().value;
            if (target) {
              if (target.isMinimized()) target.restore();
              target.show();
              target.focus();
            }
          },
          onOpenUrl(cb) {
            const url = (event: Electron.Event, value: string) => {
              if (value.startsWith('conduit://')) {
                event.preventDefault();
                cb(value);
              }
            };
            const second = (_event: Electron.Event, argv: string[]) => {
              for (const value of argv) if (value.startsWith('conduit://')) cb(value);
            };
            app.on('open-url', url);
            app.on('second-instance', second);
            return () => {
              app.off('open-url', url);
              app.off('second-instance', second);
            };
          },
        })
      : null;
  function windowShowing(wc: WebContents) {
    if (wc.isDestroyed() || !isAppIndexUrl(wc.getURL(), indexUrl)) return;
    return [...windows.values()].find((w) => !w.isDestroyed() && w.webContents === wc);
  }
  function appWindow(e: Electron.IpcMainInvokeEvent) {
    const wc = e.sender;
    if (wc.isDestroyed() || e.senderFrame !== wc.mainFrame) return;
    return windowShowing(wc);
  }
  installFileDownloads(appWindow, downloadFailed);
  ipcMain.handle(
    'desktop-library',
    async (e, method: keyof LibraryMachineCalls | keyof LibraryCopyCalls, input: unknown) => {
      const window = appWindow(e);
      const requests = { ...libraryMachineRequests, ...libraryCopyRequests };
      if (!window || typeof method !== 'string' || !Object.hasOwn(requests, method))
        throw Error('Invalid Library request');
      const result = requests[method].safeParse(input);
      if (!result.success) throw Error('Invalid Library request');
      return workbench.call(window.id, `library.${method}`, [result.data]);
    },
  );
  ipcMain.handle('desktop-machine', async (e, method: unknown, arg: unknown) => {
    const window = appWindow(e);
    if (!window) return { ok: false, error: 'no_access' };
    try {
      if (method === 'setUp') {
        const parsed = machineSetUp.safeParse(arg);
        if (parsed.success) return await call('machine.setUp', parsed.data);
      }
      if (method === 'permissions') {
        if (!isPermissionOp(arg))
          return { ok: false, error: 'invalid_value', message: 'Invalid permission request.' };
        return await workbench.call(window.id, method, [arg]);
      }
      if (method === 'config') {
        if (!isConfigOp(arg))
          return { ok: false, error: 'refused', message: 'Invalid settings request.' };
        return await workbench.call(window.id, 'config', [arg]);
      }
      if (method === 'linksReplaced.get') return await workbench.call(window.id, method, []);
      if (
        method === 'linksReplaced.dismiss' &&
        (arg === null || (typeof arg === 'string' && arg.length <= 200))
      )
        return await workbench.call(window.id, method, [arg]);
      if (method === 'settings') return await call('machine.settings', {});
      if (method === 'change') {
        const parsed = machineChange.safeParse(arg);
        if (parsed.success) return await call('machine.change', parsed.data);
      }
      if (method === 'update' && typeof arg === 'string' && arg.length > 0 && arg.length <= 64)
        return update(arg, window.id);
      return { ok: false, error: 'invalid' };
    } catch {
      if (method === 'config' || method === 'permissions')
        return { ok: false, error: 'peer_unreachable', message: 'Cannot reach the local engine.' };
      return { ok: false, error: 'machine_offline' };
    }
  });
  ipcMain.handle('desktop-network', async (e, input: DesktopRequest) => {
    const wc = e.sender;
    const trusted = () => !!appWindow(e);
    if (!trusted()) return { ok: false, error: 'no_access' };
    const source = network;
    if (!source) return { ok: false, error: origin ? 'machine_offline' : 'cloud_unreachable' };
    let client = clients.get(wc);
    if (!client) {
      const cleanup = () => {
        clients.get(wc)?.close();
        clients.delete(wc);
        wc.off('destroyed', cleanup);
        wc.off('did-start-navigation', navigate);
      };
      const navigate = (
        event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => {
        if (event.isMainFrame && !event.isSameDocument) cleanup();
      };
      wc.once('destroyed', cleanup);
      wc.on('did-start-navigation', navigate);
      client = createWindowNetwork(
        source,
        (event) => {
          // Not the frame that asked first: that can be the page a reload has just replaced.
          if (windowShowing(wc)) wc.send('desktop-network-event', event);
        },
        { window: wc.id, previews, localhost },
      );
      clients.set(wc, client);
    }
    if (input.op === 'start') {
      const window = [...windows.values()].find((w) => !w.isDestroyed() && w.webContents === wc);
      if (!window) return { ok: false, error: 'no_access' };
      const approved = await confirmAccountAction(input.op, !!(await storage()), (options) =>
        dialog.showMessageBox(window, options),
      );
      if (!approved) return { ok: true, value: false };
      if (!trusted()) return { ok: false, error: 'no_access' };
      return client.invoke(approved);
    }
    return client.invoke(input);
  });
  app.once('will-quit', () => {
    for (const client of clients.values()) client.close();
    clients.clear();
    void network?.close();
  });
  return { resumed: () => network?.resumed() };
}
