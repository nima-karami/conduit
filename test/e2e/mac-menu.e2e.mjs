/**
 * The macOS application menu (mac-app spec §2): the menu Electron really installed has the spec's
 * items, shows the user's bindings, runs its commands once, follows focus, and Close Tab closes one
 * thing at a time. Items are clicked through Electron; a key pressed through the menu bar needs a
 * visible, focused app, so those stay on the hand checklist (criteria 4 and 5).
 */
import { openFile } from './auto-save-helpers.mjs';
import {
  assert,
  centerViewShown,
  evaluateMain,
  hcTerminalOf,
  openSession,
  runScenario,
  showRightView,
} from './harness.mjs';
import {
  appMenuItem,
  clickAppMenu,
  closeWindow,
  fixtureRoot,
  focusWindow,
  macProfile,
  makeFolder,
  nextWindow,
  readAppMenu,
  readyPage,
  until,
  waitForSession,
  windowCount,
} from './mac-app-helpers.mjs';

const SEPARATOR = '-';
const expectedMenus = (name) => [
  [
    name,
    [
      `About ${name}`,
      'Check for Updates…',
      SEPARATOR,
      'Settings…',
      SEPARATOR,
      'Services',
      SEPARATOR,
      `Hide ${name}`,
      'Hide Others',
      'Show All',
      SEPARATOR,
      `Quit ${name}`,
    ],
  ],
  [
    'File',
    [
      'New Session…',
      'New Window',
      'Open Shell',
      SEPARATOR,
      'Reopen Closed Tab',
      'Save',
      SEPARATOR,
      'Close Tab',
      'Close Window',
    ],
  ],
  [
    'Edit',
    ['Undo', 'Redo', SEPARATOR, 'Cut', 'Copy', 'Paste', 'Select All', SEPARATOR, 'Find in Files'],
  ],
  [
    'View',
    [
      'Command Palette',
      'Search',
      'Sidebar',
      'Explorer',
      'Board',
      'Architecture',
      'Git History',
      'Review Changes',
      SEPARATOR,
      'Enter Full Screen',
    ],
  ],
  [
    'Session',
    [
      'Next Session',
      'Previous Session',
      'Last Session',
      SEPARATOR,
      'Open Request That Needs You',
      'Focus Terminal',
    ],
  ],
  ['Window', ['Minimize', 'Zoom', SEPARATOR, 'Bring All to Front']],
  ['Help', ["What's New", 'Conduit on GitHub', 'Report an Issue']],
];

const ROLES = [
  ['Edit', 'Cut', 'cut'],
  ['Edit', 'Copy', 'copy'],
  ['Edit', 'Paste', 'paste'],
  ['Edit', 'Select All', 'selectall'],
  ['File', 'Close Window', 'close'],
  ['View', 'Enter Full Screen', 'togglefullscreen'],
  ['Window', 'Minimize', 'minimize'],
];

const ACCELERATORS = [
  ['File', 'New Session…', 'Command+N'],
  ['File', 'New Window', 'Command+Shift+N'],
  ['File', 'Save', 'Command+S'],
  ['File', 'Close Tab', 'Command+W'],
  ['File', 'Close Window', 'Shift+Command+W'],
  ['View', 'Command Palette', 'Command+Shift+P'],
  ['View', 'Sidebar', 'Command+B'],
  ['View', 'Enter Full Screen', 'Control+Command+F'],
  // Bound to a key without Command, which macOS would take from the shell.
  ['Session', 'Focus Terminal', null],
];

const settingsPage = (page) => page.locator('.settings-page').first();

/** Choose an item, then check the renderer was asked once, for that command. */
async function runOnce(app, page, menu, item, command, { pointer = true } = {}) {
  const before = await page.evaluate(() => window.__mac.commands.length);
  await clickAppMenu(app, menu, item, { pointer });
  await page.waitForFunction((n) => window.__mac.commands.length > n, before, { timeout: 10_000 });
  const ran = await page.evaluate((n) => window.__mac.commands.slice(n), before);
  assert(
    ran.length === 1 && ran[0].command === command && ran[0].byKey === !pointer,
    `${menu} > ${item} sent ${JSON.stringify(ran)}`,
  );
}

const enabledIs = (app, menu, item, enabled) =>
  until(
    async () => (await appMenuItem(app, menu, item)).enabled === enabled,
    `${menu} > ${item} to be ${enabled ? 'enabled' : 'disabled'}`,
  );

await runScenario(
  'mac-menu',
  async ({ app, page: first, userDataDir, log }) => {
    let page = await readyPage(first);
    const folder = makeFolder(fixtureRoot('mac-menu'), 'project', {
      'a.ts': 'export const a = 1;\n',
    });
    const sid = await openSession(page, { path: folder });
    await focusWindow(app, page);

    const name = await evaluateMain(app, ({ app: electronApp }) => electronApp.name);
    await until(() => readAppMenu(app), 'an application menu');
    const shown = (await readAppMenu(app)).map((top) => [
      top.label,
      top.items.map((i) => (i.type === 'separator' ? SEPARATOR : i.label)),
    ]);
    const expected = expectedMenus(name);
    assert(
      JSON.stringify(shown.map(([label]) => label)) ===
        JSON.stringify(expected.map(([label]) => label)),
      `top-level menus: ${JSON.stringify(shown.map(([label]) => label))}`,
    );
    for (const [i, [label, items]] of expected.entries()) {
      // macOS appends the open windows to the Window menu.
      const got = label === 'Window' ? shown[i][1].slice(0, items.length) : shown[i][1];
      assert(JSON.stringify(got) === JSON.stringify(items), `${label}: ${JSON.stringify(got)}`);
    }
    for (const [menu, item, role] of ROLES) {
      const got = (await appMenuItem(app, menu, item)).role;
      assert(got === role, `${menu} > ${item} has role ${got}, expected ${role}`);
    }
    await until(
      async () => (await appMenuItem(app, 'File', 'Save')).accelerator !== null,
      "the window's bindings to reach the menu",
    );
    for (const [menu, item, accelerator] of ACCELERATORS) {
      const got = (await appMenuItem(app, menu, item)).accelerator;
      assert(got === accelerator, `${menu} > ${item} shows ${got}, expected ${accelerator}`);
    }
    log('the installed menu has the spec’s items, roles and default keys ✓');

    await runOnce(app, page, name, 'Settings…', 'openSettings');
    await settingsPage(page).waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('.settings__navitem', { hasText: 'Shortcuts' }).click();
    await page
      .getByRole('button', { name: 'Record shortcut for Toggle sidebar', exact: true })
      .click();
    await page.keyboard.press('Meta+Shift+U');
    await until(
      async () => (await appMenuItem(app, 'View', 'Sidebar')).accelerator === 'Command+Shift+U',
      'the rebound key to reach the menu',
    );
    await page.locator('.settings-page__back').click();
    await settingsPage(page).waitFor({ state: 'detached', timeout: 10_000 });
    log('rebinding a command changed its menu key ✓');

    await runOnce(app, page, 'View', 'Command Palette', 'openCommands');
    await page.locator('.palette').waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('.palette__input').focus();
    await enabledIs(app, 'Edit', 'Undo', true);
    await page.keyboard.press('Escape');
    await page.locator('.palette').waitFor({ state: 'hidden', timeout: 10_000 });
    log('clicking an item ran its command once; Undo is on in a text field ✓');

    await page.locator('.termhost:visible .termpane').first().click();
    await page.waitForFunction(() =>
      document.activeElement?.classList.contains('xterm-helper-textarea'),
    );
    await enabledIs(app, 'Edit', 'Undo', false);
    await enabledIs(app, 'Edit', 'Redo', false);
    log('Undo and Redo turned off when the terminal took focus ✓');

    const extra = await nextWindow(app, () => clickAppMenu(app, 'File', 'New Window'));
    await windowCount(app, 2);
    await closeWindow(app, extra);
    await windowCount(app, 1);
    await focusWindow(app, page);

    await runOnce(app, page, 'Edit', 'Find in Files', 'openGlobalSearch');
    await page.waitForFunction(() => document.activeElement?.matches('.search__inputbox textarea'));
    await page.evaluate(() => {
      window.addEventListener('keydown', (e) => {
        if (e.code === 'KeyB') window.__boardKeyRefused = e.defaultPrevented;
      });
    });
    await page.keyboard.press('Meta+Shift+B');
    assert(
      await page.evaluate(() => window.__boardKeyRefused === true),
      'the Board key pressed in a search field was left for the menu',
    );
    assert((await centerViewShown(page)) === 'editor', 'the Board key ran in a search field');
    await runOnce(app, page, 'View', 'Board', 'openBoard', { pointer: false });
    await until(async () => (await centerViewShown(page)) === 'board', 'the Board from a field');
    await runOnce(app, page, 'File', 'Close Tab', 'closeTab');
    await until(async () => (await centerViewShown(page)) === 'editor', 'the Board to close again');
    log('from a search field the Board item ran without a pointer, and its key did not ✓');

    // Sent, not caused: real full screen would show the test window.
    const browserWindow = await app.browserWindow(page);
    await browserWindow.evaluate((w) => w.emit('enter-full-screen'));
    await appMenuItem(app, 'View', 'Exit Full Screen');
    const plain = await nextWindow(app, () => clickAppMenu(app, 'File', 'New Window'));
    await focusWindow(app, plain);
    await appMenuItem(app, 'View', 'Enter Full Screen');
    await focusWindow(app, page);
    await appMenuItem(app, 'View', 'Exit Full Screen');
    await browserWindow.evaluate((w) => w.emit('leave-full-screen'));
    await appMenuItem(app, 'View', 'Enter Full Screen');
    await closeWindow(app, plain);
    await windowCount(app, 1);
    await focusWindow(app, page);
    log('the full screen item followed the focused window ✓');

    await showRightView(page, 'files');
    await openFile(page, 'a.ts');
    const fileTab = page.locator('[data-tabid^="file:"]');
    await runOnce(app, page, 'View', 'Board', 'openBoard');
    await until(async () => (await centerViewShown(page)) === 'board', 'the Board');
    await runOnce(app, page, name, 'Settings…', 'openSettings');
    await settingsPage(page).waitFor({ state: 'visible', timeout: 10_000 });

    await runOnce(app, page, 'File', 'Close Tab', 'closeTab');
    await settingsPage(page).waitFor({ state: 'detached', timeout: 10_000 });
    await until(
      async () => (await centerViewShown(page)) === 'board',
      'the Board to still be there under Settings',
    );
    await runOnce(app, page, 'File', 'Close Tab', 'closeTab');
    await until(async () => (await centerViewShown(page)) === 'editor', 'the Board to close');
    assert((await fileTab.count()) === 1, 'Close Tab closed the editor tab with the Board');
    await page.locator('.viewer__monaco .monaco-editor').first().waitFor({ state: 'visible' });
    await runOnce(app, page, 'File', 'Close Tab', 'closeTab');
    await fileTab.waitFor({ state: 'detached', timeout: 10_000 });
    await windowCount(app, 1);
    log('Close Tab closed Settings, then the Board, then the tab ✓');

    await clickAppMenu(app, 'File', 'Close Tab');
    await windowCount(app, 0);
    assert(
      hcTerminalOf(userDataDir, sid),
      'closing the last window from the menu ended its session',
    );
    await enabledIs(app, 'File', 'Close Tab', false);
    await enabledIs(app, 'View', 'Board', false);
    for (const [menu, item] of [
      [name, 'Settings…'],
      [name, `About ${name}`],
      ['File', 'New Session…'],
      ['File', 'New Window'],
    ]) {
      assert((await appMenuItem(app, menu, item)).enabled, `${item} is off with no window open`);
    }
    page = await nextWindow(app, () => clickAppMenu(app, name, 'Settings…'));
    await settingsPage(page).waitFor({ state: 'visible', timeout: 15_000 });
    await waitForSession(page, sid);
    log('with no tab it closed the window, and Settings then opened one ✓');
  },
  macProfile('mac-menu'),
);
