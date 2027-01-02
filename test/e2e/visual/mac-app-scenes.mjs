/**
 * The screens the Mac app work changed (docs/specs/2026-12-18-mac-app.md), for the owner's sign-off.
 *
 * Windows stay hidden, so the traffic lights, the menu bar and the Dock are never in these pictures.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  evaluateMain,
  fixtureMkdtemp,
  launchApp,
  motionAtRest,
  openAccountSettings,
  openSession,
  profileDir,
  REPO,
} from '../harness.mjs';
import { isolatedHome } from '../helpers/conduit-mcp-helpers.mjs';
import { patchMain } from '../main-process-patch.mjs';
import { updateMessages } from './update-messages.mjs';

const CARD = '.update-card[data-update-toast]';
const VERSION = '9.9.9';

const UPDATE_MESSAGES = updateMessages(process.platform);

const REFUSED = { status: 'refused', version: VERSION, message: UPDATE_MESSAGES.refused };

/** The channel and shape the updater's own broadcast uses, as in update-toast.e2e.mjs. */
const sendUpdate = (app, status) =>
  evaluateMain(
    app,
    ({ BrowserWindow }, message) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('to-webview', message);
    },
    { type: 'updateStatus', ...status },
  );

/** The event macOS causes; really going full screen would show the window. */
const windowEvent = async (app, page, event) =>
  (await app.browserWindow(page)).evaluate((w, name) => {
    w.emit(name);
  }, event);

const settingsRegion = (page) => page.getByRole('region', { name: 'Settings', exact: true });

async function openSettings(page, tab) {
  const settings = settingsRegion(page);
  if (!(await settings.isVisible())) await openAccountSettings(page);
  await settings.getByRole('button', { name: tab, exact: true }).click();
  return settings;
}

async function showWorkbench(page) {
  const settings = settingsRegion(page);
  if (await settings.isVisible()) await settings.locator('.settings-page__back').click();
  await page.locator('.termpane').first().waitFor({ state: 'visible' });
}

async function about({ app, page }, status, text) {
  const settings = await openSettings(page, 'About');
  await sendUpdate(app, status);
  await settings.locator('.about__updatestatus', { hasText: text }).waitFor({ state: 'visible' });
}

const PREVIEW = '0.86.0-preview.11';
/** About as an installed Preview shows it: main.js sends this version with every state from here on. */
const installed = (app, version) =>
  patchMain(
    app,
    ({ BrowserWindow }, version) => {
      for (const { webContents } of BrowserWindow.getAllWindows()) {
        const own = Object.getPrototypeOf(webContents).send;
        webContents.send = function (channel, message, ...more) {
          const shown =
            message?.type === 'state' && version
              ? { ...message, about: { ...message.about, version } }
              : message;
          return own.call(this, channel, shown, ...more);
        };
      }
    },
    version,
  );

/** The choice is really made and saved; only the updater's answer to it is a stand-in. */
async function versions({ app, page }, { version, choose, status, text }) {
  const settings = await openSettings(page, 'About');
  await installed(app, version);
  for (const name of choose) {
    const option = settings.locator('.about__channel [role="radio"]', { hasText: name });
    await option.click();
    await option.and(page.locator('[aria-checked="true"]')).waitFor({ state: 'visible' });
  }
  await sendUpdate(app, status);
  await settings
    .locator('[data-tab="about"]')
    .getByText(text, { exact: true })
    .waitFor({ state: 'visible' });
  if (version)
    await settings.locator('.about__version', { hasText: version }).waitFor({ state: 'visible' });
  // The mark of the choice slides there (packages/client/motion/sliding-fill.ts).
  await settings.locator('.about__channel [data-sliding-fill]').waitFor({ state: 'detached' });
  // The scenes after this one show the app's own version again.
  return () => installed(app);
}

async function card({ app, page }, status) {
  await showWorkbench(page);
  await sendUpdate(app, status);
  await page.locator(`${CARD}[data-update-state="${status.status}"]`).waitFor({ state: 'visible' });
}

const SCENES = {
  async 'mac-topbar-windowed'({ page }) {
    await showWorkbench(page);
    await page.locator('.topbar--mac:not(.topbar--fullscreen)').waitFor({ state: 'visible' });
  },
  async 'mac-topbar-full-screen'({ app, page }) {
    await showWorkbench(page);
    await windowEvent(app, page, 'enter-full-screen');
    await page.locator('.topbar--mac.topbar--fullscreen').waitFor({ state: 'visible' });
    return () => windowEvent(app, page, 'leave-full-screen');
  },
  async 'mac-settings-general-menu-bar'({ page }) {
    const settings = await openSettings(page, 'General');
    // Off in the capture profile, on by default.
    const notifications = settings
      .getByText('Notify me when an agent finishes or needs me')
      .locator('xpath=ancestor::*[.//*[@role="switch"]][1]')
      .getByRole('switch');
    await notifications.click();
    await notifications.and(page.locator('[aria-checked="true"]')).waitFor({ state: 'visible' });
    const lines = [
      settings.getByText('Show in menu bar'),
      settings.getByText('Notify me when an agent finishes or needs me'),
    ];
    await lines[0].evaluate((node) => node.scrollIntoView({ block: 'center' }));
    for (const line of lines) {
      const box = await line.boundingBox();
      const height = await page.evaluate(() => innerHeight);
      assert(box && box.y >= 0 && box.y + box.height <= height, 'A Mac setting is out of view');
    }
    return () => notifications.click();
  },
  async 'mac-shortcuts'({ page }) {
    const settings = await openSettings(page, 'Shortcuts');
    await settings.getByText(/⌘/).first().waitFor({ state: 'visible' });
  },
  'update-about-unsupported': (ctx) =>
    about(
      ctx,
      { status: 'unsupported', message: UPDATE_MESSAGES.unsupported },
      UPDATE_MESSAGES.unsupported,
    ),
  'update-about-refused': (ctx) => about(ctx, REFUSED, 'macOS refused the update'),
  'update-about-error': (ctx) =>
    about(ctx, { status: 'error', message: UPDATE_MESSAGES.offline }, UPDATE_MESSAGES.offline),
  'update-about-stable': (ctx) =>
    versions(ctx, { choose: ['Stable'], status: { status: 'up-to-date' }, text: 'Up to date' }),
  'update-about-preview': (ctx) =>
    versions(ctx, {
      version: PREVIEW,
      choose: ['Preview'],
      status: { status: 'up-to-date' },
      text: 'Up to date',
    }),
  'update-about-preview-not-ready': (ctx) =>
    versions(ctx, {
      version: PREVIEW,
      choose: ['Preview'],
      status: { status: 'up-to-date', notReady: '0.86.0-preview.12' },
      text: "Preview 12 isn't ready for this system yet",
    }),
  'update-about-back-to-stable': (ctx) =>
    versions(ctx, {
      version: PREVIEW,
      choose: ['Preview', 'Stable'],
      status: { status: 'preview-kept' },
      text: 'You keep this Preview.',
    }),
  'update-card-ready': (ctx) =>
    card(ctx, { status: 'ready', version: VERSION, releaseNotes: 'Conduit for Mac.' }),
  'update-card-refused': (ctx) => card(ctx, REFUSED),
  'update-card-install-failed': (ctx) =>
    card(ctx, { status: 'error', message: UPDATE_MESSAGES.installFailed, installing: true }),
};

/** A picture for sign-off must not say whose machine took it. */
export async function assertNothingPersonal(page, name) {
  const text = await page.evaluate(() => {
    const terminals = Object.values(window.__terms ?? {}).map((term) => {
      const { active } = term.buffer;
      return Array.from(
        { length: active.length },
        (_, i) => active.getLine(i)?.translateToString(true) ?? '',
      ).join('\n');
    });
    return [document.body.innerText, ...terminals].join('\n').replaceAll('\\', '/');
  });
  const user = userInfo().username;
  for (const personal of [homedir().replaceAll('\\', '/'), hostname(), `${user}@`, `/${user}/`])
    assert(!text.includes(personal), `${name} shows a user name, host name or home path`);
}

/** Runs the scenes in one hidden app, in the registry's order. */
export async function runMacAppScenes({ theme, scenes, prepare, capture }) {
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
        lastSeenVersion: version,
        // A notification would appear on the desktop of whoever runs this.
        osAttention: false,
        // About shows the recent log, which is full of this machine's paths.
        logging: false,
      },
    }),
  );
  const root = fixtureMkdtemp('conduit-app-shots-');
  const folder = join(root, 'Storefront');
  mkdirSync(join(folder, 'src'), { recursive: true });
  writeFileSync(join(folder, 'README.md'), '# Storefront\n');
  writeFileSync(join(folder, 'src', 'cart.ts'), 'export const items = [];\n');
  const launched = await launchApp({
    // cmd.exe's own prompt is the folder, which is under the user's home there.
    env: { CONDUIT_E2E: '1', ...env, PROMPT: '$G ', BASH_SILENCE_DEPRECATION_WARNING: '1' },
    userDataDir,
  });
  const { app, page, cleanup } = launched;
  try {
    await prepare(launched);
    const sessionId = await openSession(page, { path: folder });
    // A new shell counts as working at first, which would differ from picture to picture.
    await page.waitForFunction(
      (id) => window.__sessions.find((s) => s.id === id)?.busy === false,
      sessionId,
      { timeout: 20_000 },
    );
    for (const [name, show] of Object.entries(SCENES)) {
      if (!scenes.includes(name)) continue;
      const leave = await show(launched);
      await motionAtRest(page, name);
      await assertNothingPersonal(page, name);
      await capture(name, launched);
      await leave?.();
    }
  } finally {
    await closeApp(app, page).catch((error) => console.error('[shoot] close failed', error));
    await cleanup();
    rmSync(root, { recursive: true, force: true });
  }
}
