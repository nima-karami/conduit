/**
 * Shared driver for the mac-* scenarios (docs/specs/archive/2026-12-18-mac-app.md). Windows stay hidden, so
 * macOS never gives them focus, a click on the Dock or a key through the menu bar: those arrive as
 * the Electron events and menu clicks they cause. Real keys and clicks are the hand checklist's.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  evaluateMain,
  fixtureMkdtemp,
  logicalLines,
  pollUntil,
  profileDir,
  tapBridge,
  typeLine,
} from '../harness.mjs';
import { notRunReason } from '../platform.mjs';
import { macPreloadSource } from './mac-preload-helpers.mjs';

/** A fresh profile with the seams of mac-preload-helpers.mjs, as `runScenario` options. */
export function macProfile(label, options = {}) {
  // runScenario ends before it launches anything, so leave no profile behind.
  if (notRunReason(label) !== null) return {};
  const userDataDir = profileDir(label);
  const preload = join(userDataDir, 'e2e-mac-seams.cjs');
  writeFileSync(preload, macPreloadSource({ file: preload, ...options }));
  return { userDataDir, preload, openFolder: false };
}

/** Real paths, because /tmp and /var are links on a Mac and the app reports what they point to. */
export function fixtureRoot(label) {
  return realpathSync(fixtureMkdtemp(`conduit-${label}-`));
}

export function makeFolder(root, name, files = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return dir;
}

/** Poll, then fail with `what`; returns the value found. */
export async function until(fn, what, timeoutMs = 15_000, intervalMs = 50) {
  const got = await pollUntil(fn, timeoutMs, intervalMs);
  assert(got, `timed out waiting for ${what}`);
  return got;
}

export const windowIds = (app) =>
  evaluateMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.id));

export const windowCount = (app, count) =>
  until(async () => (await windowIds(app)).length === count, `${count} open window(s)`);

/** What the red button does: the window's own `close`, with its guard. */
export const closeWindow = async (app, page) =>
  (await app.browserWindow(page)).evaluate((w) => w.close());

/** A hidden window never becomes key, so the app hears of focus only from the event. */
export const focusWindow = async (app, page) =>
  (await app.browserWindow(page)).evaluate((w) => {
    w.emit('focus');
  });

/** The Dock click of a running app. */
export const clickDock = (app) =>
  evaluateMain(app, ({ app: electronApp }) => {
    electronApp.emit('activate', {}, false);
  });

const exposed = new WeakSet();

/**
 * `window.__terms` (terminal-pane.tsx) in this page and in every window opened later. A pane looks
 * for it once, when it mounts, which in a reopened window is before a scenario can reach the page.
 */
async function exposeTerminals(page) {
  const context = page.context();
  if (!exposed.has(context)) {
    exposed.add(context);
    await context.addInitScript(() => {
      window.__terms = {};
    });
    await page.evaluate(() => {
      window.__terms ??= {};
    });
  }
  assert(
    await page.evaluate(() => !!window.__terms),
    'this window loaded without __terms, so its terminals cannot be read (a harness fault)',
  );
}

/** Records every host message type the mac scenarios assert on, and the latest settings. */
export async function readyPage(page) {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => !!window.agentDeck, null, { timeout: 20_000 });
  await exposeTerminals(page);
  await page.evaluate(() => {
    if (window.__mac) return;
    window.__mac = { settings: null, settled: 0, updates: [], commands: [], asks: 0 };
    window.agentDeck.subscribe((m) => {
      if (m.type === 'state') window.__mac.settings = m.settings ?? window.__mac.settings;
      if (m.type === 'serverSettings:result') window.__mac.settled = m.requestId;
      if (m.type === 'updateStatus') window.__mac.updates.push(m);
      if (m.type === 'menu:command') window.__mac.commands.push(m);
      if (m.type === 'confirmQuit') window.__mac.asks += 1;
    });
  });
  await tapBridge(page);
  await page.waitForFunction(() => window.__mac.settings !== null, null, { timeout: 20_000 });
  return page;
}

/** Runs `open` and returns the page of the window it opens. */
export async function nextWindow(app, open) {
  const [page] = await Promise.all([app.waitForEvent('window', { timeout: 20_000 }), open()]);
  return readyPage(page);
}

export const waitForSession = (page, sessionId) =>
  page.waitForFunction((id) => (window.__sessions ?? []).some((s) => s.id === id), sessionId, {
    timeout: 20_000,
  });

let shellAsks = 0;

/**
 * Has the shell print its own pid, and reads the answer off the rendered terminal. `line` is what it
 * printed, for `sameShell` to look for later.
 * @returns {Promise<{ pid: number, line: string }>}
 */
export async function askShell(page, sessionId) {
  shellAsks += 1;
  const tag = `E2EPID${shellAsks}`;
  await until(
    async () => (await logicalLines(page, sessionId))?.some((l) => l.trim() !== ''),
    `the terminal of ${sessionId} to show anything`,
    20_000,
  );
  await typeLine(page, sessionId, `echo ${tag}=$$`);
  const line = await until(
    async () =>
      (await logicalLines(page, sessionId))?.find((l) => new RegExp(`^${tag}=\\d+$`).test(l)),
    `the shell of ${sessionId} to answer ${tag}`,
    20_000,
  );
  return { pid: Number(line.slice(tag.length + 1)), line };
}

/**
 * The reopened window shows the terminal as it was left, and typing reaches the same shell. A quiet
 * shell sends nothing new, so what is on screen can only be the history hc replays on attach
 * (electron/terminal-host.ts `attach`). Nothing is typed before that is checked.
 */
export async function sameShell(page, sessionId, before, what) {
  const back = await pollUntil(
    async () => (await logicalLines(page, sessionId))?.includes(before.line),
    20_000,
  );
  if (!back) {
    const lines = await logicalLines(page, sessionId);
    const seen =
      lines === null
        ? 'has no terminal mounted'
        : lines.every((l) => l.trim() === '')
          ? 'is blank'
          : `shows ${JSON.stringify(lines.filter((l) => l.trim() !== ''))}`;
    assert(false, `${what}: the reopened pane ${seen}; it should show ${before.line}`);
  }
  const now = await askShell(page, sessionId);
  assert(now.pid === before.pid, `${what}: the shell is pid ${now.pid}, it was ${before.pid}`);
  return now;
}

/** Over the settings channel the renderer uses; resolves once the host has sent them back. */
export async function setUiSettings(page, patch) {
  await page.evaluate((p) => {
    window.agentDeck.post({ type: 'updateSettings', settings: { ...window.__mac.settings, ...p } });
  }, patch);
  await page.waitForFunction(
    (p) => Object.entries(p).every(([k, v]) => window.__mac.settings[k] === v),
    patch,
    { timeout: 10_000 },
  );
}

let settingsRequest = 900_000;

export async function setServerSetting(page, patch) {
  settingsRequest += 1;
  await page.evaluate(
    ({ p, requestId }) =>
      window.agentDeck.post({ type: 'updateServerSettings', patch: p, requestId }),
    { p: patch, requestId: settingsRequest },
  );
  await page.waitForFunction(
    (p) => Object.entries(p).every(([k, v]) => window.__mac.settings[k] === v),
    patch,
    { timeout: 10_000 },
  );
}

/**
 * The application menu macOS has, read from Electron: `{ label, items: [{ label, role, accelerator,
 * enabled, type }] }` per top-level menu, or null when none is set.
 */
export const readAppMenu = (app) =>
  evaluateMain(app, ({ Menu }) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) return null;
    return menu.items.map((top) => ({
      label: top.label,
      items: (top.submenu?.items ?? []).map((item) => ({
        label: item.label,
        type: item.type,
        role: item.role ? String(item.role).toLowerCase() : null,
        accelerator: item.accelerator ? String(item.accelerator) : null,
        enabled: item.enabled,
      })),
    }));
  });

export async function appMenuItem(app, menuLabel, itemLabel) {
  const menu = await readAppMenu(app);
  const item = menu
    ?.find((top) => top.label === menuLabel)
    ?.items.find((candidate) => candidate.label === itemLabel);
  assert(item, `no menu item ${menuLabel} > ${itemLabel}`);
  return item;
}

/**
 * The host takes a page's messages in order, so its answer to this one (which changes nothing)
 * means it has handled everything the page posted before.
 */
export async function hostCaughtUp(page) {
  settingsRequest += 1;
  await page.evaluate(
    (requestId) => window.agentDeck.post({ type: 'updateServerSettings', patch: {}, requestId }),
    settingsRequest,
  );
  await page.waitForFunction((id) => window.__mac.settled === id, settingsRequest, {
    timeout: 10_000,
  });
}

/**
 * A mouse click on an item. With `pointer: false`, any other choice, such as arrow keys and Enter or
 * an accessibility press: Electron reports those as triggered by the accelerator.
 */
export async function clickAppMenu(app, menuLabel, itemLabel, { pointer = true } = {}) {
  await until(
    async () => (await appMenuItem(app, menuLabel, itemLabel)).enabled,
    `${menuLabel} > ${itemLabel} to be enabled; macOS runs nothing else`,
  );
  await evaluateMain(
    app,
    ({ Menu }, [top, label, triggeredByAccelerator]) => {
      const submenu = Menu.getApplicationMenu().items.find((m) => m.label === top).submenu;
      submenu.items
        .find((i) => i.label === label)
        .click({ triggeredByAccelerator }, undefined, undefined);
    },
    [menuLabel, itemLabel, !pointer],
  );
}
