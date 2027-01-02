import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, openAccountSettings, profileDir, runScenario } from '../../harness.mjs';
import { releaseText } from '../../release-text.mjs';

const { changelog } = releaseText();
const expectedVersions = [...changelog.matchAll(/^## \[v?(\d[^\]]*)\]/gm)].map((match) => match[1]);

// With no lastSeenVersion, the post-update toast provides the What's new entry point.
const userDataDir = profileDir('settings-release-notes');
writeFileSync(join(userDataDir, 'settings.json'), JSON.stringify({ version: 1, settings: {} }));

runScenario(
  'settings-release-notes',
  async ({ page, log }) => {
    const toast = page.locator('[data-post-update-toast]');
    await toast.waitFor({ state: 'visible', timeout: 15000 });

    const settings = page.getByRole('region', { name: 'Settings', exact: true });
    const header = settings.locator('.settings__head');
    const heading = header.getByRole('heading', { name: 'Release notes', level: 1, exact: true });
    const back = header.getByRole('button', { name: 'Back', exact: true });
    const releaseButton = settings.getByRole('button', { name: 'Release notes', exact: true });
    const notes = settings.locator('[data-release-notes="ready"]');
    const focused = page.locator(':focus');

    async function waitForReleaseNotes() {
      await heading.waitFor({ state: 'visible' });
      await notes.waitFor({ state: 'visible' });
      await back.and(focused).waitFor({ state: 'visible' });
      assert(
        (await settings.locator('.settings__navitem--active').textContent()) === 'About',
        'About remains active while viewing Release notes',
      );
    }

    await openAccountSettings(page);
    await settings.locator('.settings__navitem', { hasText: 'About' }).click();
    await releaseButton.click();
    await waitForReleaseNotes();
    const versions = notes.locator('[data-release-version]');
    const labels = await versions.getByRole('heading', { level: 2 }).allTextContents();
    assert(
      JSON.stringify(labels) === JSON.stringify(expectedVersions),
      'every released version appears in bundled changelog order',
    );
    assert(
      (await versions.first().locator('li').count()) > 0 &&
        (await versions.last().locator('li').count()) > 0,
      'the newest and oldest releases both render their notes',
    );

    const headerBefore = await heading.boundingBox();
    const pane = settings.locator('.settings__pane');
    const scrollTop = await pane.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    assert(scrollTop > 0, 'the Settings pane scrolls through older notes');
    assert(headerBefore?.y === (await heading.boundingBox())?.y, 'the header stays in place');
    log(`read ${labels.length} versions in one scrolling page`);

    await back.click();
    await releaseButton.and(focused).waitFor();
    await releaseButton.click();
    await waitForReleaseNotes();
    assert(
      (await pane.evaluate((el) => el.scrollTop)) === 0,
      'reopening starts at the newest notes',
    );
    await page.keyboard.press('Escape');
    await releaseButton.and(focused).waitFor();
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });
    log('Back and Escape return to the About row');

    await toast.getByRole('button', { name: "What's new" }).click();
    const dialog = page.locator('[role="dialog"][data-whats-new]');
    await dialog.getByRole('button', { name: 'All release notes' }).click();
    await dialog.waitFor({ state: 'detached' });
    await waitForReleaseNotes();
    await settings.locator('.settings-page__back').click();
    await settings.waitFor({ state: 'detached' });
    log('What’s new opens Release notes and focuses Back');
  },
  { userDataDir },
);
