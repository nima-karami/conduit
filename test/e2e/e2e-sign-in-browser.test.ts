import { expect, it, vi } from 'vitest';
import { installSignInBrowser } from './helpers/sign-in-browser.mjs';

const origin = 'http://127.0.0.1:3210';
function desktop(isPackaged: boolean) {
  return {
    app: { isPackaged },
    shell: { openExternal: vi.fn() },
    dialog: { showMessageBox: vi.fn() },
  };
}
it('cannot install the test browser in packaged Electron, even on loopback', () => {
  const electron = desktop(true);
  const before = { ...electron.shell, ...electron.dialog };
  expect(() => installSignInBrowser(electron, origin)).toThrow(/packaged/i);
  expect(electron.shell.openExternal).toBe(before.openExternal);
  expect(electron.dialog.showMessageBox).toBe(before.showMessageBox);
});
it('limits sign-in to the exact loopback test Cloud and restores the original functions', async () => {
  const electron = desktop(false);
  const open = electron.shell.openExternal;
  expect(() => installSignInBrowser(electron, 'https://cloud.example')).toThrow();
  installSignInBrowser(electron, origin);
  const id = crypto.randomUUID();
  try {
    await expect(
      electron.shell.openExternal(`http://127.0.0.1:3211/desktop/${id}`),
    ).rejects.toThrow();
    await electron.shell.openExternal(`${origin}/desktop/${id}`);
  } finally {
    const state = Reflect.get(globalThis, '__conduitSignIn');
    expect(state.restore()).toBe(id);
  }
  expect(electron.shell.openExternal).toBe(open);
});
