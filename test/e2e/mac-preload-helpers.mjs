/**
 * What a Mac scenario needs in place before Conduit's main.js runs: Playwright hands the app over
 * only after that. `macPreloadSource` is written to a file and loaded with Electron's `-r`.
 * Side-effect-free, so unit tests can run the seam against a fake Electron.
 */

/**
 * Runs inside Electron's main process. Self-contained: it is serialised with `toString()`.
 * @param {any} electron
 * @param {{ file: string, openBeforeReady?: string[], nativeUpdater?: boolean }} options
 */
export function installMacSeams(electron, options) {
  const { app, autoUpdater, BrowserWindow, Tray } = electron;
  // Left in argv, this file would look like one the user asked Conduit to open.
  const at = process.argv.indexOf(options.file);
  if (at > 0) process.argv.splice(at - 1, 2);

  const seams = { trays: [], early: null, installs: 0, installError: 'e2e: install failed' };
  globalThis.__e2eMac = seams;

  // Electron can read a tray's title back, but not its tooltip or its menu.
  const trayOf = (tray) => {
    let entry = seams.trays.find((t) => t.tray === tray);
    if (!entry) {
      entry = { tray, toolTip: '', menu: null };
      seams.trays.push(entry);
    }
    return entry;
  };
  const wrapTray = (method, note) => {
    const real = Tray.prototype[method];
    Tray.prototype[method] = function (...args) {
      note(this, args[0]);
      return real.apply(this, args);
    };
  };
  wrapTray('setToolTip', (tray, text) => {
    trayOf(tray).toolTip = text;
  });
  wrapTray('setContextMenu', (tray, menu) => {
    trayOf(tray).menu = menu;
  });
  wrapTray('destroy', (tray) => {
    seams.trays = seams.trays.filter((t) => t.tray !== tray);
  });

  const early = options.openBeforeReady ?? [];
  if (early.length > 0) {
    const onListener = (event) => {
      if (event !== 'open-file') return;
      app.removeListener('newListener', onListener);
      // The listener is added right after this event.
      queueMicrotask(() => {
        seams.early = { ready: app.isReady(), prevented: 0 };
        const ev = {
          preventDefault: () => {
            seams.early.prevented += 1;
          },
        };
        for (const path of early) app.emit('open-file', ev, path);
      });
    };
    app.on('newListener', onListener);
  }

  if (options.nativeUpdater) {
    // An unsigned app can't use Squirrel. Electron's own order: announce, close every window, then
    // install; here the install always fails, because a success would replace the app under test.
    autoUpdater.setFeedURL = () => {};
    autoUpdater.checkForUpdates = () => {};
    autoUpdater.quitAndInstall = () => {
      seams.installs += 1;
      autoUpdater.emit('before-quit-for-update');
      const fail = () =>
        setImmediate(() => autoUpdater.emit('error', new Error(seams.installError)));
      const open = BrowserWindow.getAllWindows();
      let left = open.length;
      if (left === 0) fail();
      for (const w of open) {
        w.once('closed', () => {
          left -= 1;
          if (left === 0) fail();
        });
        w.close();
      }
    };
  }
}

/** @param {Parameters<typeof installMacSeams>[1]} options */
export function macPreloadSource(options) {
  return `(${installMacSeams.toString()})(require('electron'), ${JSON.stringify(options)});\n`;
}
