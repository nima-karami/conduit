import type { BrowserWindow } from 'electron';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createDesktopLocalhost } from '../workbench/remote-localhost';
import { createDesktopRemotePreviews } from '../workbench/remote-preview';
import { installDesktopNetwork } from './electron-network';

const { create, handle, source } = vi.hoisted(() => ({
  create: vi.fn(),
  handle: vi.fn(),
  source: {
    peer: () => null,
    status: () => ({ state: 'signed-out' }),
    subscribe: vi.fn((_listener: () => void) => () => {}),
  },
}));
vi.mock('./index', () => ({
  createDesktopNetwork(options: object) {
    create(options);
    return source;
  },
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1', on: vi.fn(), once: vi.fn() },
  ipcMain: { handle },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: {},
  dialog: {},
}));
it('only accepts the main frame of a registered app window, including a lowercase Windows drive', async () => {
  const sender = {
    mainFrame: {},
    getURL: () => 'file:///c:/app/index.html',
    isDestroyed: () => false,
  };
  const event = { sender, senderFrame: sender.mainFrame };
  const windows = new Map<number, BrowserWindow>();
  const call = vi.fn().mockResolvedValue({ ok: true, value: { session: 's' } });
  const workbench = { call: vi.fn().mockResolvedValue({ ok: true, value: null }) };
  installDesktopNetwork({
    cloudHooks: {},
    downloadFailed: vi.fn(),
    windows,
    call,
    workbench,
    previews: createDesktopRemotePreviews(),
    localhost: createDesktopLocalhost(),
    focus: () => undefined,
    update: vi.fn(),
    userData: 'unused',
    indexUrl: 'file:///C:/app/index.html',
  });
  const invoke = handle.mock.calls.find(([name]) => name === 'desktop-machine')?.[1];
  expect(await invoke(event, 'settings')).toEqual({ ok: false, error: 'no_access' });
  windows.set(1, { id: 1, isDestroyed: () => false, webContents: sender } as BrowserWindow);
  expect(await invoke({ ...event, senderFrame: {} }, 'settings')).toEqual({
    ok: false,
    error: 'no_access',
  });
  expect(await invoke({ ...event, sender: { ...sender } }, 'settings')).toEqual({
    ok: false,
    error: 'no_access',
  });
  const url = sender.getURL;
  sender.getURL = () => 'file:///C:/app/other.html';
  expect(await invoke(event, 'settings')).toMatchObject({ ok: false, error: 'no_access' });
  sender.getURL = url;
  expect(call).not.toHaveBeenCalled();
  const request = { cli: 'test', step: 'login' };
  expect(await invoke(event, 'setUp', request)).toMatchObject({ ok: true });
  expect(call).toHaveBeenCalledExactlyOnceWith('machine.setUp', request);
  expect(await invoke(event, 'setUp', {})).toMatchObject({ ok: false });
  await invoke(event, 'config', { op: 'settings.get' });
  await invoke(event, 'linksReplaced.get');
  await invoke(event, 'linksReplaced.dismiss', null);
  workbench.call.mockRejectedValueOnce(Error('offline'));
  expect(await invoke(event, 'config', { op: 'settings.get' })).toMatchObject({
    ok: false,
    error: 'peer_unreachable',
    message: expect.any(String),
  });
  expect(workbench.call.mock.calls).toEqual([
    [1, 'config', [{ op: 'settings.get' }]],
    [1, 'linksReplaced.get', []],
    [1, 'linksReplaced.dismiss', [null]],
    [1, 'config', [{ op: 'settings.get' }]],
  ]);
});

it('keeps telling a window that reloads, although its old page asked once more on the way out', async () => {
  vi.stubEnv('CONDUIT_CLOUD_ORIGIN', 'https://cloud.example.com');
  onTestFinished(() => void vi.unstubAllEnvs());
  handle.mockClear();
  let navigate: (event: object) => void = () => {};
  const sender = {
    mainFrame: {},
    getURL: () => 'file:///app/index.html',
    isDestroyed: () => false,
    on: (name: string, listener: typeof navigate) => {
      if (name === 'did-start-navigation') navigate = listener;
    },
    once: vi.fn(),
    off: vi.fn(),
    send: vi.fn(),
  };
  const cloudHooks = { headers: () => ({}) };
  installDesktopNetwork({
    cloudHooks,
    windows: new Map([[1, { id: 1, isDestroyed: () => false, webContents: sender }]]),
    userData: 'unused',
    indexUrl: 'file:///app/index.html',
    previews: createDesktopRemotePreviews(),
    localhost: createDesktopLocalhost(),
  } as unknown as Parameters<typeof installDesktopNetwork>[0]);
  expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ cloudHooks }));
  const invoke = handle.mock.calls.find(([name]) => name === 'desktop-network')?.[1];
  // Electron forgets the sending frame of a request once that document is gone.
  let gone = false;
  const old = {
    sender,
    get senderFrame() {
      return gone ? null : sender.mainFrame;
    },
  };
  await invoke(old, { op: 'status' });
  navigate({ isMainFrame: true, isSameDocument: false });
  await invoke(old, { op: 'status' });
  gone = true;
  await invoke({ sender, senderFrame: sender.mainFrame }, { op: 'status' });
  sender.send.mockClear();
  source.subscribe.mock.lastCall?.[0]();
  expect(sender.send).toHaveBeenCalledExactlyOnceWith('desktop-network-event', {
    t: 'status',
    status: { state: 'signed-out' },
  });
});
