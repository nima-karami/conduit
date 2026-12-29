/**
 * Signed out, Conduit is Editor and nothing else (network core §2.4 item 2): no view switch, no
 * palette entry for it, and Back never leaves Editor. The way in is at the foot of the left pane.
 */
import { assert, openSession, runScenario } from '../../harness.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

// Without a Cloud there is no way in to offer. Nothing listens at this one, and nothing needs it to.
await runScenario(
  'view-switch',
  async ({ page }) => {
    await openSession(page, { path: project });
    await page.locator('.workbench').waitFor();
    const back = page.getByRole('button', { name: /^Back/ });
    await back.waitFor();

    assert(
      (await page.getByRole('radiogroup', { name: 'View', exact: true }).count()) === 0,
      'signed out, the app bar has no view switch',
    );
    assert((await page.locator('.dash').count()) === 0, 'signed out, there is no Dashboard');
    assert(await back.isDisabled(), 'signed out, there is nothing to go back to');

    await page.getByRole('button', { name: /Search sessions, agents, files$/ }).click();
    await page.locator('.palette').waitFor();
    await page.keyboard.type('>dashboard');
    await page.locator('.palette__empty, .palette__row').first().waitFor();
    assert(
      (await page.locator('.palette__row', { hasText: 'Show Dashboard' }).count()) === 0,
      'signed out, the palette does not offer Dashboard',
    );
    // The first Escape empties the field, the second closes.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    const terminal = await page.locator('.workbench').evaluate((bench) => {
      const { x, y, width, height } = bench.getBoundingClientRect();
      return bench.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    });
    assert(terminal, 'Editor is on top');

    // Not pressed: it opens the person's own browser.
    await page.getByRole('button', { name: 'You', exact: true }).click();
    const signIn = page.getByRole('menuitem', { name: 'Sign in', exact: true });
    await signIn.waitFor();
    const onTop = await signIn.evaluate((item) => {
      const box = item.getBoundingClientRect();
      return item.contains(
        document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
      );
    });
    assert(onTop, 'Sign in is in the account menu, on top');
  },
  { env: { ...process.env, CONDUIT_CLOUD_ORIGIN: 'http://127.0.0.1:9' } },
);
