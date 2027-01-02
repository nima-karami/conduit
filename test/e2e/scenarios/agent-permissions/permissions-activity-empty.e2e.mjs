import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { assert, openAccountSettings, runScenario } from '../../harness.mjs';
import { fakeAgentProfile, isolatedHome } from '../../helpers/conduit-mcp-helpers.mjs';

const userDataDir = fakeAgentProfile('permissions-activity-empty');
const { env } = isolatedHome(userDataDir);

async function capture(page, filename) {
  const directory = process.env.CONDUIT_PERMISSIONS_EVIDENCE_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, filename) });
}

await runScenario(
  'permissions-activity-empty',
  async ({ page, log }) => {
    await openAccountSettings(page);
    const settings = page.locator('.settings-page');
    await settings.getByRole('button', { name: 'Permissions', exact: true }).click();
    await settings.getByRole('tab', { name: 'Activity', exact: true }).click();
    const activity = page.getByRole('region', { name: 'Permissions Activity' });
    const refresh = settings.getByRole('button', { name: 'Refresh', exact: true });
    const filters = settings.getByRole('button', { name: 'Filters', exact: true });
    await activity.getByRole('heading', { name: 'Permissions Activity' }).waitFor();
    await activity.getByText('No activity', { exact: true }).waitFor();
    assert((await activity.getByRole('alert').count()) === 0, 'empty Activity showed an error');
    assert((await activity.getByRole('table').count()) === 0, 'empty Activity invented rows');
    assert(await refresh.isEnabled(), 'Refresh is unavailable');
    await filters.click();
    const panel = page.getByLabel('Activity filters');
    for (const name of ['Agent', 'Decision']) {
      const field = panel.getByRole('button', { name, exact: true });
      await field.waitFor();
      assert(await field.isEnabled(), `${name} filter is unavailable`);
    }
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await capture(page, '18-activity-empty.png');
    log('first-run empty state and accessible controls verified');

    // A directory at a retained day filename is a real unreadable day on every supported platform.
    const day = new Date().toISOString().slice(0, 10);
    mkdirSync(join(userDataDir, 'conduit-mcp', 'activity', `${day}.jsonl`), { recursive: true });
    await refresh.click();
    const alert = activity.getByRole('alert');
    await alert.waitFor();
    assert(
      /could not be read|unavailable/i.test(await alert.innerText()),
      'Activity did not explain the unreadable store',
    );
    assert(
      (await activity.getByText('No activity', { exact: true }).count()) === 0,
      'unreadable Activity was presented as empty',
    );
    assert((await activity.getByRole('table').count()) === 0, 'unreadable Activity invented rows');
    assert(
      (await activity.getByRole('button', { name: /allow.*once/i }).count()) === 0,
      'unreadable Activity exposed an authorization action',
    );
    assert(await refresh.isEnabled(), 'retry is unavailable');
    await capture(page, '19-activity-unavailable.png');
    log('unreadable retained day is reported without inferring history');
  },
  { userDataDir, env },
);
