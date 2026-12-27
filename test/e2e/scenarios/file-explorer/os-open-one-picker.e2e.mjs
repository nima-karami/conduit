/**
 * One OS-open request shows one "Open in Conduit" picker, even when a host error dialog shows beside
 * it. The picker and the dialog are numbered by separate counters, and when they met at one number
 * they shared a React key: replacing the error left a second picker behind. Seen when the background
 * service starts late: its first failed calls raise errors as the launch picker appears.
 */
import { assert, evaluateMain, runScenario } from '../../harness.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

runScenario(
  'os-open-one-picker',
  async ({ app, page, log }) => {
    const picker = page.getByRole('dialog', { name: 'Open in Conduit' });
    const error = page.locator('.modal__backdrop').filter({ hasText: 'Something went wrong' });
    const pickers = () => picker.count();
    const hostError = (message) =>
      evaluateMain(
        app,
        ({ BrowserWindow }, text) => {
          for (const window of BrowserWindow.getAllWindows())
            window.webContents.send('to-webview', { type: 'error', message: text });
        },
        message,
      );
    /** The number in the React key of the component that owns this dialog. */
    const keyNumber = (dialog) =>
      dialog.evaluate((element) => {
        const fiber = Object.keys(element).find((k) => k.startsWith('__reactFiber'));
        for (let f = element[fiber]; f; f = f.return)
          if (f.key !== null && typeof f.type === 'function')
            return Number(/\d+$/.exec(f.key)?.[0]);
        return null;
      });

    // The launch picker, for the folder this scenario starts the app with: the window's first.
    await picker.waitFor({ state: 'visible' });
    const pickerNumber = await keyNumber(picker);
    const errorNumbers = [];
    // Each error replaces the last and takes the next number, so the first two pass the picker's.
    for (const n of [1, 2]) {
      await hostError(`failure ${n}`);
      await error.filter({ hasText: `failure ${n}` }).waitFor();
      errorNumbers.push(await keyNumber(page.getByRole('alertdialog')));
      log(`after error ${n}: ${await pickers()} picker(s)`);
      assert((await pickers()) === 1, `an error dialog made ${await pickers()} pickers`);
    }
    log(`picker ${pickerNumber}, errors ${errorNumbers.join(', ')}`);
    // Without a meeting this would pass on the bug too.
    assert(
      errorNumbers.slice(0, -1).includes(pickerNumber),
      `no error shared the picker's number ${pickerNumber}: ${errorNumbers}`,
    );
    await error.getByRole('button', { name: 'Dismiss' }).click();
    await error.waitFor({ state: 'detached' });
    assert((await pickers()) === 1, `after the errors, ${await pickers()} pickers`);

    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'detached' });
    assert((await pickers()) === 0, 'closing the picker leaves none');
    log('one request, one picker');
  },
  { settleOpen: false, openFolder: sampleProject() },
);
