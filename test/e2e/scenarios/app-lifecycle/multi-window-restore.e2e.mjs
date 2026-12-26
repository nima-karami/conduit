/**
 * A quit and a new start bring back every window: where it was, with its own agents, still running.
 */
import {
  assert,
  closeApp,
  evaluateMain,
  launchApp,
  openSession,
  phase,
  pollUntil,
  profileDir,
  REPO,
  runScenario,
  tapBridge,
} from '../../harness.mjs';

const agents = (page) =>
  page.evaluate(() => (window.__sessions || []).map(({ id, status }) => ({ id, status })));
const ready = async (page) => {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => !!window.agentDeck, null, { timeout: 20000 });
  await tapBridge(page);
};
const allBounds = (app) =>
  evaluateMain(app, ({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => window.getBounds()),
  );

const userDataDir = profileDir('windows-restore');

await runScenario(
  'multi-window-restore',
  async ({ app, page, log }) => {
    phase('two windows with an agent each');
    await tapBridge(page);
    for (const { id } of await agents(page))
      await page.evaluate((it) => window.agentDeck.post({ type: 'kill', id: it }), id);
    assert(await pollUntil(async () => (await agents(page)).length === 0, 10000), 'not cleared');
    const first = await openSession(page, { path: REPO });
    const opened = app.waitForEvent('window', { timeout: 20000 });
    await page.evaluate(() => window.agentDeck.post({ type: 'win:new' }));
    const page2 = await opened;
    await ready(page2);
    const second = await openSession(page2, { path: REPO });

    // Inside the screen, whatever its size: a window outside it is moved back in on purpose.
    const placed = await evaluateMain(app, ({ BrowserWindow, screen }) => {
      const area = screen.getPrimaryDisplay().workArea;
      const window = BrowserWindow.getAllWindows().sort((a, b) => b.id - a.id)[0];
      const [width, height] = window.getMinimumSize();
      window.setBounds({
        x: area.x + 40,
        y: area.y + 30,
        width: Math.max(width, Math.min(1000, area.width - 80)),
        height: Math.max(height, Math.min(640, area.height - 60)),
      });
      return window.getBounds();
    });
    log('second window', placed);
    await closeApp(app, page);

    phase('both come back');
    // No folder argument: a launch with one asks to start another agent beside the restored ones.
    const again = await launchApp({ userDataDir, openFolder: false });
    try {
      assert(
        await pollUntil(async () => (await allBounds(again.app)).length === 2, 15000),
        `expected two windows, got ${JSON.stringify(await allBounds(again.app))}`,
      );
      const owned = [];
      for (const window of again.app.windows()) {
        await ready(window);
        assert(
          await pollUntil(async () => {
            const [only, ...more] = await agents(window);
            return more.length === 0 && only?.status === 'running';
          }, 30000),
          `a window should have one running agent: ${JSON.stringify(await agents(window))}`,
        );
        owned.push((await agents(window))[0].id);
      }
      assert(
        [first, second].every((id) => owned.includes(id)),
        `agents ${first} and ${second} should each have a window: ${owned}`,
      );
      const near = (a, b) => ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) <= 8);
      const now = await allBounds(again.app);
      assert(
        now.some((bounds) => near(bounds, placed)),
        `no window is at ${JSON.stringify(placed)}: ${JSON.stringify(now)}`,
      );
    } finally {
      await closeApp(again.app, again.page);
    }
  },
  { userDataDir },
);
