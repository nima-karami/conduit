import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { macPreloadSource } from './helpers/mac-preload-helpers.mjs';

type Options = Parameters<typeof macPreloadSource>[0];

const FILE = '/tmp/seams.cjs';

class FakeWindow extends EventEmitter {
  close = vi.fn(() => this.emit('closed'));
}

function load(options: Partial<Options> = {}) {
  class Tray {
    calls: unknown[][] = [];
    setToolTip(text: string) {
      this.calls.push(['setToolTip', text]);
    }
    setContextMenu(menu: unknown) {
      this.calls.push(['setContextMenu', menu]);
    }
    destroy() {
      this.calls.push(['destroy']);
    }
  }
  const windows: FakeWindow[] = [];
  const app = Object.assign(new EventEmitter(), { isReady: () => false });
  const autoUpdater = Object.assign(new EventEmitter(), {
    setFeedURL: () => {
      throw new Error('native');
    },
    checkForUpdates: () => {
      throw new Error('native');
    },
    quitAndInstall: () => {
      throw new Error('native');
    },
  });
  const electron = { app, autoUpdater, BrowserWindow: { getAllWindows: () => windows }, Tray };
  const fakeProcess = { argv: ['/e/Electron', '--user-data-dir=/p', '-r', FILE, '/repo'] };
  const fakeGlobal: { __e2eMac?: { trays: unknown[]; early: unknown; installs: number } } = {};
  // The source runs as Electron runs it: from a file, with only its own `require`.
  new Function('require', 'process', 'globalThis', macPreloadSource({ file: FILE, ...options }))(
    () => electron,
    fakeProcess,
    fakeGlobal,
  );
  const seams = fakeGlobal.__e2eMac;
  if (!seams) throw new Error('the preload installed nothing');
  return { app, autoUpdater, Tray, windows, argv: fakeProcess.argv, seams };
}

describe('the Mac scenario preload', () => {
  it('takes itself out of argv, so the app does not open it as a file', () => {
    expect(load().argv).toEqual(['/e/Electron', '--user-data-dir=/p', '/repo']);
  });

  it('records each live tray and still calls the real one', () => {
    const { Tray, seams } = load();
    const tray = new Tray();
    const menu = { items: [] };
    tray.setToolTip('Conduit');
    tray.setContextMenu(menu);
    expect(seams.trays).toEqual([{ tray, toolTip: 'Conduit', menu }]);
    expect(tray.calls).toEqual([
      ['setToolTip', 'Conduit'],
      ['setContextMenu', menu],
    ]);
    tray.destroy();
    expect(seams.trays).toEqual([]);
  });

  it('opens the early files once the app listens, before it is ready', async () => {
    const { app, seams } = load({ openBeforeReady: ['/a', '/b.ts'] });
    const opened: string[] = [];
    app.on('open-file', (ev: { preventDefault(): void }, path: string) => {
      ev.preventDefault();
      opened.push(path);
    });
    await Promise.resolve();
    expect(opened).toEqual(['/a', '/b.ts']);
    expect(seams.early).toEqual({ ready: false, prevented: 2 });
  });

  it('stands in for a native install that closes every window, then fails', async () => {
    const { autoUpdater, seams, windows } = load({ nativeUpdater: true });
    windows.push(new FakeWindow(), new FakeWindow());
    const events: string[] = [];
    autoUpdater.on('before-quit-for-update', () => {
      events.push(`announced, ${windows.filter((w) => w.close.mock.calls.length).length} closed`);
    });
    const failed = new Promise<Error>((resolve) => autoUpdater.once('error', resolve));
    autoUpdater.quitAndInstall();
    expect((await failed).message).toBe('e2e: install failed');
    expect(events).toEqual(['announced, 0 closed']);
    expect(windows.every((w) => w.close.mock.calls.length === 1)).toBe(true);
    expect(seams.installs).toBe(1);
  });

  it('also fails an install asked for with no window open', async () => {
    const { autoUpdater } = load({ nativeUpdater: true });
    const failed = new Promise<Error>((resolve) => autoUpdater.once('error', resolve));
    autoUpdater.quitAndInstall();
    expect((await failed).message).toBe('e2e: install failed');
  });

  it('leaves the native updater alone unless asked', () => {
    expect(() => load().autoUpdater.quitAndInstall()).toThrow('native');
  });
});
