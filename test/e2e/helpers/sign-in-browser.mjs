// patchMain serializes this function. It is never imported by Desktop.
export function installSignInBrowser({ app, shell, dialog }, origin) {
  if (app.isPackaged !== false) throw Error('Cannot install a test browser in a packaged app');
  const base = new URL(origin);
  if (
    base.origin !== origin ||
    base.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(base.hostname) ||
    !base.port
  )
    throw Error('Expected loopback test Cloud');
  if (globalThis.__conduitSignIn) throw Error('Browser already installed');
  const open = shell.openExternal,
    show = dialog.showMessageBox;
  let id;
  globalThis.__conduitSignIn = {
    restore() {
      shell.openExternal = open;
      dialog.showMessageBox = show;
      delete globalThis.__conduitSignIn;
      return id;
    },
  };
  shell.openExternal = async (value) => {
    const url = new URL(value);
    const match = /^\/desktop\/([a-f0-9-]{36})$/.exec(url.pathname);
    if (url.origin !== origin || !match || id) throw Error('Unexpected sign-in destination');
    id = match[1];
  };
  dialog.showMessageBox = async (...args) => {
    const options = args.at(-1);
    if (options.message !== 'Sign in for this session?' || options.buttons[0] !== 'Sign in')
      throw Error('Unexpected account dialog');
    return { response: 0, checkboxChecked: false };
  };
}
