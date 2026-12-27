import type { HostToWebview } from '@conduit/workspace/protocol';
import type { UpdateChannel } from '@conduit/workspace/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const { EventEmitter } = require('node:events') as typeof import('node:events');
  const updater = Object.assign(new EventEmitter(), {
    logger: null as unknown,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: true,
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn(),
    quitAndInstall: vi.fn(),
  });
  return { native: new EventEmitter(), updater, version: '0.84.0', fetch: vi.fn() };
});
vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => h.version },
  autoUpdater: h.native,
  net: { fetch: h.fetch },
  shell: {},
}));
vi.mock('electron-updater', () => ({ autoUpdater: h.updater }));
vi.mock('node:fs', () => ({
  existsSync: () => true,
  constants: { W_OK: 2 },
  accessSync: () => {},
}));

import { checkForUpdate, initUpdater, updateChannelChanged } from './updater';

type UpdateStatus = Extract<HostToWebview, { type: 'updateStatus' }>;
const MINUTE = 60_000;
const FILES: Record<string, string> = { win32: 'latest.yml', darwin: 'latest-mac.yml' };
let sent: UpdateStatus[] = [];
let channel: UpdateChannel = 'stable';
let stop = () => {};
let listed: { version: string; ready: boolean }[] = [];
let platform = 'win32';
let cancelled = 0;

const last = () => sent[sent.length - 1];
const settle = () => vi.advanceTimersByTimeAsync(0);
async function start(setting: UpdateChannel, system = 'win32') {
  platform = system;
  channel = setting;
  vi.stubGlobal('process', {
    ...process,
    platform,
    arch: 'x64',
    execPath: '/Applications/Conduit.app/Contents/MacOS/Conduit',
    env: {},
    resourcesPath: '/r',
  });
  stop = initUpdater(
    (m) => {
      if (m.type === 'updateStatus') sent.push(m);
      return true;
    },
    undefined,
    undefined,
    () => channel,
  );
  await settle();
}
async function choose(next: UpdateChannel) {
  channel = next;
  updateChannelChanged();
  await settle();
}
/** The updater finds this version; its download ends only when the test says so. */
function finds(version: string) {
  let finish = () => {};
  h.updater.checkForUpdates.mockImplementation(async () => {
    h.updater.emit('checking-for-update');
    h.updater.emit('update-available', { version });
    const downloadPromise = new Promise<void>((resolve, reject) => {
      finish = () => {
        h.updater.emit('update-downloaded', { version, downloadedFile: `/c/${version}.exe` });
        resolve();
      };
      h.updater.once('cancel', () => reject(new Error('cancelled')));
    });
    return {
      downloadPromise,
      cancellationToken: {
        cancel: () => {
          cancelled += 1;
          h.updater.emit('cancel');
        },
      },
    };
  });
  return () => finish();
}
const list = (...versions: [string, boolean][]) => {
  listed = versions.map(([version, ready]) => ({ version, ready }));
};

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  listed = [];
  cancelled = 0;
  h.version = '0.84.0';
  h.updater.allowPrerelease = true;
  h.updater.setFeedURL.mockReset();
  h.updater.checkForUpdates.mockReset().mockResolvedValue(null);
  h.fetch.mockReset().mockImplementation(async () =>
    Response.json(
      listed.map(({ version, ready }) => ({
        tag_name: `v${version}`,
        draft: false,
        assets: ready ? [{ name: FILES[platform], state: 'uploaded' }] : [],
      })),
    ),
  );
});
afterEach(() => {
  stop();
  h.updater.removeAllListeners();
  h.native.removeAllListeners();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('with the setting Stable', () => {
  it('never asks for a Preview', async () => {
    await start('stable');
    expect(h.updater.checkForUpdates).toHaveBeenCalledOnce();
    expect(h.updater.allowPrerelease).toBe(false);
    expect(h.updater.setFeedURL).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('offers nothing on an installed Preview, which stays', async () => {
    h.version = '0.85.0-preview.3';
    await start('stable');
    expect(last().status).toBe('preview-kept');
    expect(h.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('checks every 4 hours', async () => {
    await start('stable');
    await vi.advanceTimersByTimeAsync(239 * MINUTE);
    expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });
});

describe('with the setting Preview', () => {
  it('points the updater at the newest Preview that this system can have', async () => {
    list(['0.85.0-preview.12', false], ['0.85.0-preview.11', true]);
    const finish = finds('0.85.0-preview.11');
    await start('preview');
    expect(h.updater.setFeedURL).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'generic',
        url: expect.stringMatching(/\/v0\.85\.0-preview\.11$/),
      }),
    );
    finish();
    expect(last()).toMatchObject({
      status: 'ready',
      version: '0.85.0-preview.11',
      notReady: '0.85.0-preview.12',
    });
  });

  it('is up to date without asking the updater, which could find a Stable', async () => {
    h.version = '0.85.0-preview.12';
    list(['0.85.0-preview.12', true]);
    await start('preview');
    expect(last().status).toBe('up-to-date');
    expect(h.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('says that there is no Preview yet', async () => {
    await start('preview');
    expect(last().status).toBe('no-preview');
  });

  it('looks every 30 minutes, and an update that is ready stays on offer meanwhile', async () => {
    list(['0.85.0-preview.3', true]);
    const finish = finds('0.85.0-preview.3');
    await start('preview');
    finish();
    await settle();
    sent = [];
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(sent.map((m) => m.status)).toEqual(['ready']);
    h.fetch.mockRejectedValue(new Error('net::ERR_INTERNET_DISCONNECTED'));
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(sent.map((m) => m.status)).toEqual(['ready']);
  });

  it('drops the word about a Preview once it can be had', async () => {
    list(['0.85.0-preview.4', false], ['0.85.0-preview.3', true]);
    h.version = '0.85.0-preview.3';
    await start('preview');
    expect(last()).toMatchObject({ status: 'up-to-date', notReady: '0.85.0-preview.4' });
    list(['0.85.0-preview.4', true]);
    const finish = finds('0.85.0-preview.4');
    checkForUpdate();
    await settle();
    finish();
    expect(last().status).toBe('ready');
    expect(last().notReady).toBeUndefined();
  });

  it('tells in plain words that it is offline', async () => {
    h.fetch.mockRejectedValue(new Error('net::ERR_INTERNET_DISCONNECTED'));
    await start('preview');
    expect(last()).toMatchObject({
      status: 'error',
      message: expect.stringMatching(/couldn't reach/),
    });
  });
});

describe('changing the setting', () => {
  it('takes a downloaded Preview back, so quitting does not install it', async () => {
    list(['0.85.0-preview.3', true]);
    const finish = finds('0.85.0-preview.3');
    await start('preview');
    finish();
    expect(h.updater.autoInstallOnAppQuit).toBe(true);
    h.updater.checkForUpdates.mockResolvedValue(null);
    sent = [];
    await choose('stable');
    expect(h.updater.autoInstallOnAppQuit).toBe(false);
    expect(sent.map((m) => m.status)).not.toContain('ready');
    expect(h.updater.setFeedURL).toHaveBeenLastCalledWith(
      expect.objectContaining({ provider: 'github' }),
    );
  });

  it('installs that Preview on quit again after switching back', async () => {
    list(['0.85.0-preview.3', true]);
    finds('0.85.0-preview.3')();
    await start('preview');
    await choose('stable');
    const again = finds('0.85.0-preview.3');
    await choose('preview');
    again();
    expect(h.updater.autoInstallOnAppQuit).toBe(true);
    expect(last().status).toBe('ready');
  });

  it('stops a running download before it asks for the other kind', async () => {
    const finish = finds('0.84.1');
    await start('stable');
    list(['0.85.0-preview.3', true]);
    await choose('preview');
    expect(cancelled).toBe(1);
    expect(h.fetch).toHaveBeenCalledOnce();
    finish();
  });

  it('ignores a download that ended while the setting changed', async () => {
    finds('0.84.1');
    await start('stable');
    channel = 'preview';
    h.updater.autoInstallOnAppQuit = false;
    h.updater.emit('update-downloaded', { version: '0.84.1', downloadedFile: '/c/a.exe' });
    expect(sent.map((m) => m.status)).not.toContain('ready');
    expect(h.updater.autoInstallOnAppQuit).toBe(false);
  });

  it('looks at once, then at the pace of the new setting', async () => {
    await start('stable');
    await choose('preview');
    expect(h.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it('says on a Mac that macOS will still install what it already has', async () => {
    list(['0.85.0-preview.3', true]);
    const finish = finds('0.85.0-preview.3');
    await start('preview', 'darwin');
    finish();
    h.native.emit('update-downloaded');
    expect(last().status).toBe('ready');
    h.updater.checkForUpdates.mockImplementation(async () => {
      h.updater.emit('update-not-available');
      return null;
    });
    await choose('stable');
    expect(last()).toMatchObject({ status: 'up-to-date', willInstall: '0.85.0-preview.3' });
  });

  it('does not offer it when macOS accepts it only after the change', async () => {
    list(['0.85.0-preview.3', true]);
    const finish = finds('0.85.0-preview.3');
    await start('preview', 'darwin');
    finish();
    h.updater.checkForUpdates.mockImplementation(async () => {
      h.updater.emit('update-not-available');
      return null;
    });
    await choose('stable');
    h.native.emit('update-downloaded');
    expect(sent.map((m) => m.status)).not.toContain('ready');
    expect(last()).toMatchObject({ status: 'up-to-date', willInstall: '0.85.0-preview.3' });
  });
});
