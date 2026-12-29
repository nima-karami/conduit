import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostToWebview } from '../../../packages/workspace/protocol';

const h = vi.hoisted(() => {
  const { EventEmitter } = require('node:events') as typeof import('node:events');
  const native = Object.assign(new EventEmitter(), { quitAndInstall: vi.fn() });
  const updater = Object.assign(new EventEmitter(), {
    logger: null as unknown,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checkForUpdates: vi.fn(() => Promise.resolve()),
    quitAndInstall: vi.fn(),
  });
  // MacUpdater.js: a request before Squirrel has the update installs as soon as it does.
  const macInstall = () => {
    let squirrelHasIt = false;
    native.on('update-downloaded', () => {
      squirrelHasIt = true;
    });
    updater.quitAndInstall.mockImplementation(() => {
      if (squirrelHasIt) native.quitAndInstall();
      else native.on('update-downloaded', () => native.quitAndInstall());
    });
  };
  return { native, updater, macInstall, delivered: true, hasFeed: true, writable: true };
});
vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '0.84.0' },
  autoUpdater: h.native,
  shell: {},
}));
vi.mock('electron-updater', () => ({ autoUpdater: h.updater }));
vi.mock('node:fs', () => ({
  existsSync: () => h.hasFeed,
  constants: { W_OK: 2 },
  accessSync: () => {
    if (!h.writable) throw new Error('EROFS');
  },
}));

import {
  canInstallUpdate,
  checkForUpdate,
  initUpdater,
  macUpdateBlock,
  quitAndInstall,
  UPDATES_UNAVAILABLE_MSG,
  updateStatusForNewWindow,
} from './updater';

const INSTALLED = '/Applications/Conduit.app/Contents/MacOS/Conduit';
const TRANSLOCATED =
  '/private/var/folders/x/AppTranslocation/ABC/d/Conduit.app/Contents/MacOS/Conduit';
const IMAGE = '/Volumes/Conduit 1.0.0/Conduit.app/Contents/MacOS/Conduit';

type UpdateStatus = Extract<HostToWebview, { type: 'updateStatus' }>;
let stop: () => void = () => {};
const sent: UpdateStatus[] = [];
const statuses = () => sent.map((m) => m.status);

function start(platform: string, execPath = INSTALLED) {
  vi.stubGlobal('process', { ...process, platform, execPath, env: {}, resourcesPath: '/r' });
  stop = initUpdater((m) => {
    if (m.type === 'updateStatus') sent.push(m);
    return h.delivered;
  });
}
const offer = (version: string) => h.updater.emit('update-available', { version });
const downloaded = (version: string) =>
  h.updater.emit('update-downloaded', { version, downloadedFile: `/c/${version}.zip` });
const fail = (message: string, extra: object = {}) =>
  h.updater.emit('error', Object.assign(new Error(message), extra));

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0;
  h.hasFeed = true;
  h.writable = true;
  h.delivered = true;
  h.native.quitAndInstall.mockReset();
  h.updater.checkForUpdates.mockClear();
  h.updater.quitAndInstall.mockReset();
});
afterEach(() => {
  stop();
  h.updater.removeAllListeners();
  h.native.removeAllListeners();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ready on a Mac', () => {
  it('waits for the native updater to accept the download', () => {
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    expect(statuses()).toEqual(['available']);
    h.native.emit('update-downloaded');
    expect(sent.at(-1)).toMatchObject({ status: 'ready', version: '2.0.0' });
  });

  it.each(['win32', 'linux'])('comes with the download on %s', (platform) => {
    start(platform);
    downloaded('2.0.0');
    expect(sent.at(-1)).toMatchObject({ status: 'ready', version: '2.0.0' });
    expect(canInstallUpdate()).toBe(true);
    expect(h.native.listenerCount('update-downloaded')).toBe(0);
  });

  it('ignores an install request until then, so the download does not install by itself', () => {
    h.macInstall();
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    expect(canInstallUpdate()).toBe(false);
    expect(quitAndInstall()).toBe(false);
    h.native.emit('update-downloaded');
    expect(h.native.quitAndInstall).not.toHaveBeenCalled();
    expect(canInstallUpdate()).toBe(true);
    expect(quitAndInstall()).toBe(true);
    expect(h.native.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('starts over when a newer version is offered', () => {
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    h.native.emit('update-downloaded');
    offer('3.0.0');
    expect(canInstallUpdate()).toBe(false);
  });
});

describe('a refused update on a Mac', () => {
  it.each([
    ['by domain', 'bad signature', { domain: 'SQRLCodeSignatureErrorDomain' }],
    [
      'by the measured message',
      'Code signature at URL file:///x/ did not pass validation: code failed to satisfy specified code requirement(s)',
      {},
    ],
  ])('is reported as refused, %s', async (_name, message, extra) => {
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    fail(message, extra);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toMatchObject({ status: 'refused', version: '2.0.0' });
    expect(statuses()).not.toContain('ready');
    expect(canInstallUpdate()).toBe(false);
  });

  it('keeps any other failure an error', async () => {
    start('darwin');
    fail('net::ERR_CONNECTION_RESET');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toMatchObject({ status: 'error' });
  });
});

describe('an install that fails', () => {
  it('is marked on a Mac, where the error comes after the request, and only once', async () => {
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    h.native.emit('update-downloaded');
    quitAndInstall();
    fail('ShipIt failed');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toEqual({
      type: 'updateStatus',
      status: 'error',
      message: "Conduit couldn't install the update. The details are in the log.",
      installing: true,
    });
    fail('net::ERR_CONNECTION_RESET');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).not.toHaveProperty('installing');
  });

  it('is over once the update is refused, so a later error is not an install failure', async () => {
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    h.native.emit('update-downloaded');
    quitAndInstall();
    fail('bad signature', { domain: 'SQRLCodeSignatureErrorDomain' });
    fail('net::ERR_CONNECTION_RESET');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toMatchObject({ status: 'error' });
    expect(sent.at(-1)).not.toHaveProperty('installing');
  });

  it('is marked on Windows, where the error comes during the request', async () => {
    start('win32');
    h.updater.quitAndInstall.mockImplementationOnce(() => {
      fail('installer missing');
    });
    quitAndInstall();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toMatchObject({ status: 'error', installing: true });
    fail('net::ERR_CONNECTION_RESET');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).not.toHaveProperty('installing');
  });
});

describe('a release with no Mac feed yet', () => {
  const missing = () =>
    fail('Cannot find latest-mac.yml', { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' });

  it('counts as up to date and is checked again within 30 minutes, once', async () => {
    start('darwin');
    missing();
    missing();
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses()).toEqual(['up-to-date', 'up-to-date']);
    h.updater.checkForUpdates.mockClear();
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(h.updater.checkForUpdates).toHaveBeenCalledOnce();
  });

  it('does not check again after the updater stopped', async () => {
    start('darwin');
    missing();
    stop();
    h.updater.checkForUpdates.mockClear();
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(h.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('keeps an accepted update ready', async () => {
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    h.native.emit('update-downloaded');
    missing();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toMatchObject({ status: 'ready', version: '2.0.0' });
  });

  it('stays an error on Windows', async () => {
    start('win32');
    missing();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)?.status).toBe('error');
  });
});

describe('a copy that cannot update', () => {
  it('knows a translocated copy and a read-only disk image from an installed one', () => {
    const block = (p: string, writable: boolean) => macUpdateBlock(p, () => writable);
    expect(block(TRANSLOCATED, true)).toMatch(/Applications/);
    expect(block(IMAGE, false)).toMatch(/Applications/);
    expect(block('/Volumes/Work/Conduit.app/Contents/MacOS/Conduit', true)).toBeNull();
    expect(block(INSTALLED, false)).toBeNull();
  });

  it.each([
    ['translocated', TRANSLOCATED, true, /Applications/],
    ['without a feed', INSTALLED, false, UPDATES_UNAVAILABLE_MSG],
  ])('%s: says unsupported, never checks, and says so again when asked', (_n, exe, feed, text) => {
    h.hasFeed = feed;
    start('darwin', exe);
    checkForUpdate();
    expect(statuses()).toEqual(['unsupported', 'unsupported']);
    expect(sent[0].message).toMatch(text);
    expect(h.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it.each(['linux', 'win32'])('says unsupported without a feed on %s too', (platform) => {
    h.hasFeed = false;
    start(platform, TRANSLOCATED);
    checkForUpdate();
    const status = {
      type: 'updateStatus',
      status: 'unsupported',
      message: UPDATES_UNAVAILABLE_MSG,
    };
    expect(sent).toEqual([status, status]);
  });
});

describe('the status for a new window', () => {
  it('is the latest one on a Mac, and nothing elsewhere', () => {
    start('darwin');
    expect(updateStatusForNewWindow()).toBeNull();
    offer('2.0.0');
    downloaded('2.0.0');
    h.native.emit('update-downloaded');
    expect(updateStatusForNewWindow()).toMatchObject({ status: 'ready', version: '2.0.0' });
    stop();
    h.updater.removeAllListeners();
    start('linux');
    downloaded('2.0.0');
    expect(updateStatusForNewWindow()).toBeNull();
  });

  const failInstall = async () => {
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    h.native.emit('update-downloaded');
    quitAndInstall();
    fail('ShipIt failed');
    await vi.advanceTimersByTimeAsync(0);
  };

  it('tells one window about an install that failed with none open', async () => {
    h.delivered = false;
    await failInstall();
    expect(updateStatusForNewWindow()).toMatchObject({ status: 'error', installing: true });
    expect(updateStatusForNewWindow()).toBeNull();
  });

  it('does not repeat an install failure that an open window already got', async () => {
    await failInstall();
    expect(updateStatusForNewWindow()).toBeNull();
  });
});

describe('an update that is gone once the windows have closed', () => {
  it('tells the window that comes back, even when a new download has started', () => {
    start('darwin');
    offer('2.0.0');
    downloaded('2.0.0');
    h.native.emit('update-downloaded');
    h.delivered = false;
    offer('3.0.0');
    expect(quitAndInstall()).toBe(false);
    expect(h.updater.quitAndInstall).not.toHaveBeenCalled();
    h.updater.emit('download-progress', { percent: 10 });
    expect(updateStatusForNewWindow()).toEqual({
      type: 'updateStatus',
      status: 'error',
      message: "Conduit couldn't install the update. The details are in the log.",
      installing: true,
    });
    expect(updateStatusForNewWindow()).toMatchObject({ status: 'downloading', version: '3.0.0' });
  });
});

describe('after the updater stopped', () => {
  // AppUpdater has an error listener of its own, so a late error never throws.
  beforeEach(() => {
    h.updater.on('error', () => {});
  });
  const late = () => {
    sent.length = 0;
    offer('3.0.0');
    downloaded('3.0.0');
    h.native.emit('update-downloaded');
    h.updater.emit('update-not-available');
  };

  it('hears nothing more on a Mac, so no late event starts a timer', async () => {
    start('darwin');
    stop();
    late();
    h.updater.checkForUpdates.mockClear();
    fail('Cannot find latest-mac.yml', { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' });
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(sent).toEqual([]);
    expect(h.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it.each(['linux', 'win32'])(
    'still reports an install-on-quit failure on %s, which comes after the stop',
    async (platform) => {
      start(platform);
      stop();
      sent.length = 0;
      fail('installer missing');
      await vi.advanceTimersByTimeAsync(0);
      expect(sent.at(-1)).toMatchObject({ status: 'error' });
    },
  );
});
