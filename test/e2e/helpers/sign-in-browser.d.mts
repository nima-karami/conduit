export function installSignInBrowser(
  electron: {
    app: { isPackaged: boolean };
    shell: { openExternal(url: string): Promise<void> };
    dialog: { showMessageBox(...args: unknown[]): Promise<unknown> };
  },
  origin: string,
): void;
