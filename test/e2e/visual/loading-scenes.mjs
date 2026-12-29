/**
 * What waits and how the app starts (docs/plans/2026-12-26-water-loading-and-app-start.plan.md,
 * SURFACES). A load is over before a picture is taken, so the host's reply is held back.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  closeApp,
  fixtureMkdtemp,
  launchApp,
  openAccountSettings,
  openHistory,
  openSession,
  profileDir,
  REPO,
  showRightView,
} from '../harness.mjs';
import { isolatedHome } from '../helpers/conduit-mcp-helpers.mjs';
import { holdReplies } from '../helpers/hold-replies.mjs';
import { patchMain } from '../main-process-patch.mjs';
import { ensureFixtureRepo } from './fixture-repo.mjs';
import { assertNothingPersonal } from './mac-app-scenes.mjs';

const LOOK = '.still-water__under canvas, .still-water__logo canvas, .level-water > canvas';

const pane = (page, text) =>
  page.locator('#right-pane').getByText(text, { exact: true }).filter({ visible: true }).first();
const openFile = (name) => async (page) => {
  await showRightView(page, 'files');
  await pane(page, name).dblclick();
};

/** Scene: the replies held back, where it waits, and what is opened while they are. */
const LOADS = {
  'loading-code': [['fileContent'], '.docpanel', openFile('package.json')],
  'loading-text': [['fileContent'], '.docpanel', openFile('README.md')],
  'loading-picture': [['fileContent'], '.docpanel', openFile('photo.png')],
  'loading-page': [['fileContent'], '.docpanel', openFile('paper.pdf')],
  'loading-review': [
    ['fileDiff'],
    '.difftab',
    async (page) => {
      await page.reload();
      await showRightView(page, 'changes');
      await pane(page, 'app.tsx').dblclick();
    },
  ],
  'loading-history': [['git:historyResult'], '.gh', (page) => openHistory(page)],
  'loading-changes': [
    ['git:commitDiffResult'],
    '.gh__files',
    async (page) => {
      await openHistory(page);
      await page.locator('.gh__row').nth(2).dblclick();
    },
  ],
  'loading-folders': [
    ['dirEntries'],
    '.files__bar',
    // One that was open before shows the list that was kept.
    async (page, { app, unseen }) => {
      // Reading ahead would fill the tree without the reply that is held.
      await patchMain(app, ({ ipcMain }) => {
        ipcMain.removeHandler('read-tree');
        ipcMain.handle('read-tree', () => ({ ok: false }));
      });
      await openSession(page, { path: unseen });
      await showRightView(page, 'files');
    },
  ],
  'loading-settings': [
    ['mcp:state'],
    '.settings-page',
    async (page) => {
      await page.reload();
      await openAccountSettings(page);
      await page
        .getByRole('region', { name: 'Settings', exact: true })
        .getByRole('button', { name: 'Permissions', exact: true })
        .click();
      await page.getByRole('tab', { name: 'Roles', exact: true }).click();
    },
  ],
  'loading-terminal': [
    ['term:data', 'term:attach-complete'],
    '.termpane-wrap',
    async (page) => {
      await page.reload();
      await page.locator('.tab[data-tabid="__terminal__"]').click();
    },
  ],
  'loading-rows': [['state'], '.sidebar', (page) => page.reload()],
};

/**
 * Runs before the page's own code. `__at(ms)` puts the entrance at that moment: a machine that is
 * busy taking a picture would otherwise be past it.
 */
function stopEntrance() {
  const real = performance.now.bind(performance);
  new MutationObserver((_changes, observer) => {
    if (!document.querySelector('canvas[data-entrance]')) return;
    observer.disconnect();
    const began = real();
    let now = began;
    performance.now = () => now;
    window.__at = async (ms) => {
      now = began + ms;
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    };
    window.__free = () => {
      performance.now = real;
    };
  }).observe(document, { subtree: true, childList: true });
}

async function captureLoads({ app, page }, unseen, scenes, capture) {
  for (const [name, [types, place, open]] of Object.entries(LOADS)) {
    if (!scenes.includes(name)) continue;
    const letGo = await holdReplies(app, ...types);
    await open(page, { app, unseen });
    // Drawn, through with coming in, and not under the start screen of a page that was reloaded.
    await page.waitForFunction(
      ({ place, look }) =>
        !document.getElementById('start') &&
        [...document.querySelectorAll(place)].some((where) =>
          [...where.querySelectorAll(look)].some(
            (canvas) => canvas.checkVisibility() && getComputedStyle(canvas).opacity === '1',
          ),
        ),
      { place, look: LOOK },
      { timeout: 15_000 },
    );
    await assertNothingPersonal(page, name);
    await capture(name, page);
    await letGo();
    await page.waitForFunction((selector) => !document.querySelector(selector), LOOK, {
      timeout: 15_000,
    });
  }
}

/** see the plan's SURFACES table for the moments */
async function captureStart({ page }, scenes, capture) {
  let release;
  const held = new Promise((done) => {
    release = done;
  });
  const CLIENT = /\/webview\.js(\?|$)/;
  await page.route(CLIENT, async (route) => {
    await held;
    await route.continue();
  });
  if (scenes.includes('start-panels')) await page.addInitScript(stopEntrance);
  // Without its mark, a page that is navigated to is a real start again.
  await page.evaluate(() => sessionStorage.removeItem('conduit.started'));
  await page.goto(page.url(), { waitUntil: 'commit' });
  try {
    await page.waitForFunction(
      () => {
        const since = Number(document.getElementById('start')?.dataset.since);
        return since > 0 && performance.timeOrigin + performance.now() - since >= 1500;
      },
      null,
      { timeout: 15_000 },
    );
    if (scenes.includes('start-waiting')) await capture('start-waiting', page);
  } finally {
    release();
  }
  if (scenes.includes('start-panels')) {
    // Without a graphics card the start only fades.
    await page.waitForFunction(() => window.__at, null, { timeout: 15_000 });
    await page.evaluate(() => window.__at(900));
    await capture('start-panels', page);
  }
  await page.evaluate(() => window.__free?.());
  await page.waitForFunction(() => !document.getElementById('start'), null, { timeout: 15_000 });
  if (scenes.includes('start-done')) {
    await page.locator('.termpane').filter({ visible: true }).first().waitFor();
    await assertNothingPersonal(page, 'start-done');
    await capture('start-done', page);
  }
  await page.unroute(CLIENT);
}

export async function runLoadingScenes({ theme, scenes, prepare, capture }) {
  const userDataDir = profileDir('shots');
  const { homeDir, env } = isolatedHome(userDataDir);
  for (const file of ['.bashrc', '.bash_profile']) writeFileSync(join(homeDir, file), "PS1='$ '\n");
  const { version } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  writeFileSync(
    join(userDataDir, 'settings.json'),
    JSON.stringify({
      version: 1,
      settings: {
        theme: theme || undefined,
        restoreSessions: false,
        osAttention: false,
        lastSeenVersion: version,
      },
    }),
  );
  const root = fixtureMkdtemp('conduit-loading-shots-');
  const folder = join(root, 'demo-repo');
  cpSync(ensureFixtureRepo(), folder, { recursive: true });
  cpSync(join(REPO, 'test/fixtures/sample.pdf'), join(folder, 'paper.pdf'));
  cpSync(join(REPO, 'test/e2e/fixtures/sample.png'), join(folder, 'photo.png'));
  const unseen = join(root, 'storefront');
  mkdirSync(join(unseen, 'src'), { recursive: true });
  writeFileSync(join(unseen, 'README.md'), '# Storefront\n');
  const launched = await launchApp({
    env: { CONDUIT_E2E: '1', ...env, PROMPT: '$G ', BASH_SILENCE_DEPRECATION_WARNING: '1' },
    userDataDir,
    openFolder: false,
  });
  const { app, page, cleanup } = launched;
  try {
    await prepare(launched);
    await openSession(page, { path: folder });
    await captureLoads(launched, unseen, scenes, capture);
    if (scenes.some((name) => name.startsWith('start-')))
      await captureStart(launched, scenes, capture);
  } finally {
    await closeApp(app, page).catch((error) => console.error('[shoot] close failed', error));
    await cleanup();
    rmSync(root, { recursive: true, force: true });
  }
}
