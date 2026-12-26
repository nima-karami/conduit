// Only a browser for the built web client. No Desktop preload or Electron APIs in the page.
const { app, BrowserWindow } = require('electron');
const windows = new Set();
function openTab() {
  const window = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    // Use the visible code when the web page offers to hand back to the installed app.
    if (url.startsWith('conduit:')) event.preventDefault();
  });
  windows.add(window);
  window.on('closed', () => windows.delete(window));
  window.loadURL('about:blank');
}
app.whenReady().then(() => {
  app.on('conduit-open-web-tab', openTab);
  openTab();
});
