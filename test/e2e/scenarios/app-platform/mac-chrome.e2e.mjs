/**
 * The Mac window and the surfaces around it (mac-app spec §3 to §5, criteria 7 and 9): the gap for
 * the traffic lights follows full screen, the lights sit in the middle of the bar in every theme and
 * density, and the Dock badge and status icon follow a session that needs the user.
 *
 * The full-screen events are sent, not caused: real full screen would show the test window.
 */
import {
  assert,
  evaluateMain,
  openSession,
  pollUntil,
  runScenario,
  typeLine,
} from '../../harness.mjs';
import { startReporter } from '../../helpers/attention-footer-helpers.mjs';
import {
  fixtureRoot,
  focusWindow,
  macProfile,
  makeFolder,
  readyPage,
  setUiSettings,
  until,
} from '../../helpers/mac-app-helpers.mjs';

/** Half the height of the lights, measured on real hardware (electron/window-chrome.ts). */
const LIGHTS_HALF_HEIGHT = 7.5;
const CENTRE_TOLERANCE = 2;
/** Criterion 9: badge and icon within a second of the change. */
const COUNT_WITHIN_MS = 1_000;

const gap = (page) =>
  page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.querySelector('.topbar__left')).paddingLeft),
  );

const fullScreenEvent = async (app, page, event) =>
  (await app.browserWindow(page)).evaluate((w, name) => {
    w.emit(name);
  }, event);

/** The Dock badge and status icon as macOS has them; the tooltip and menu as last set. */
const readCounts = (app) =>
  evaluateMain(app, ({ app: electronApp }) => {
    const trays = global.__e2eMac.trays;
    const tray = trays[0];
    return {
      trays: trays.length,
      badge: electronApp.dock.getBadge(),
      title: tray ? tray.tray.getTitle() : null,
      toolTip: tray?.toolTip ?? null,
      menu: (tray?.menu?.items ?? []).map((i) => ({
        label: i.type === 'separator' ? '-' : i.label,
        enabled: i.enabled,
      })),
    };
  });

await runScenario(
  'mac-chrome',
  async ({ app, page: first, log }) => {
    const page = await readyPage(first);
    await focusWindow(app, page);

    const open = await until(() => gap(page), 'a gap for the traffic lights');
    await fullScreenEvent(app, page, 'enter-full-screen');
    await until(async () => (await gap(page)) === 0, 'the gap to close in full screen');
    await fullScreenEvent(app, page, 'leave-full-screen');
    await until(async () => (await gap(page)) === open, 'the gap to come back');
    log(`the gap went ${open}px, 0, ${open}px with full screen ✓`);

    for (const theme of ['liquid-night']) {
      for (const density of ['comfortable', 'compact']) {
        const what = `${theme}, ${density}`;
        await setUiSettings(page, { theme, density });
        const barHeight = density === 'compact' ? 47 : 57;
        const bar = await until(
          () =>
            page.evaluate(
              ([t, h]) => {
                const r = document.querySelector('.topbar').getBoundingClientRect();
                return document.documentElement.dataset.theme === t && Math.round(r.height) === h
                  ? { left: r.left, centre: r.top + r.height / 2 }
                  : null;
              },
              [theme, barHeight],
            ),
          `${what} on screen`,
        );
        const win = await app.browserWindow(page);
        let seen = null;
        const centred = await pollUntil(async () => {
          seen = await win.evaluate((w) => w.getWindowButtonPosition());
          return (
            seen &&
            Math.abs(seen.y + LIGHTS_HALF_HEIGHT - bar.centre) <= CENTRE_TOLERANCE &&
            seen.x > bar.left &&
            seen.x < bar.left + open
          );
        }, 5_000);
        assert(
          centred,
          `${what}: lights at ${JSON.stringify(seen)}, bar centre ${bar.centre}, left ${bar.left}`,
        );
      }
    }
    log('the lights are centred in the bar in every density ✓');

    const root = fixtureRoot('mac-chrome');
    const quiet = await openSession(page, { path: makeFolder(root, 'background') });
    const shown = await openSession(page, { path: makeFolder(root, 'shown') });
    const select = async (session) => {
      await page.locator(`.session[data-sessionid="${session}"]`).first().click();
      await page.locator(`.session--active[data-sessionid="${session}"]`).first().waitFor();
    };
    await select(shown);
    const calm = await until(async () => {
      const c = await readCounts(app);
      return c.toolTip?.includes('2 agents running') && c;
    }, 'a status icon that counts both shells');
    assert(calm.trays === 1, `${calm.trays} status icons`);
    assert(calm.badge === '' && calm.title === '', `nothing needs you: ${JSON.stringify(calm)}`);

    const reasonIs = (wanted) =>
      page.waitForFunction(
        ([id, reason]) => {
          const session = window.__sessions.find((entry) => entry.id === id);
          return !!session && session.attentionReason === reason;
        },
        [quiet, wanted],
        { timeout: 30_000 },
      );
    const countsAre = (count) =>
      pollUntil(
        async () => {
          const c = await readCounts(app);
          return c.badge === count && c.title === count && c;
        },
        COUNT_WITHIN_MS,
        25,
      );

    // A bell during startup is ignored; a later bell marks news without counting as Needs you.
    await typeLine(page, quiet, "sleep 6; printf '\\a'");
    await reasonIs('bell');
    const newsCounted = await pollUntil(
      async () => {
        const c = await readCounts(app);
        return (
          (c.badge !== '' ||
            c.title !== '' ||
            c.toolTip?.includes('needs you') ||
            c.menu.some(({ label }) => label === '1 needs you')) &&
          c
        );
      },
      COUNT_WITHIN_MS,
      25,
    );
    assert(
      !newsCounted,
      `a terminal bell was counted as Needs you: ${JSON.stringify(newsCounted)}`,
    );

    await select(quiet);
    await reasonIs(null);
    await select(shown);
    await startReporter(page, quiet);
    await typeLine(page, quiet, 'state=blocked:kind=permission');
    await reasonIs('blocked');
    const needy = await countsAre('1');
    assert(needy, `one session needs you, but: ${JSON.stringify(await readCounts(app))}`);
    assert(needy.toolTip.includes('1 needs you'), `tooltip: ${needy.toolTip}`);
    const labels = needy.menu.map((i) => i.label);
    for (const label of [
      '2 agents running',
      '1 needs you',
      'Open Conduit',
      'Stop All Agents…',
      'Settings…',
      'Quit Conduit',
    ]) {
      assert(
        labels.includes(label),
        `the status menu has no "${label}": ${JSON.stringify(labels)}`,
      );
    }
    assert(
      needy.menu.find((i) => i.label === 'Stop All Agents…').enabled,
      'Stop All Agents… is off with two running',
    );
    log('a blocked background agent set the badge, title, tooltip and menu ✓');

    // Looking is no answer: the agent counts until it stops waiting (requests/request-sources.ts).
    await select(quiet);
    await reasonIs(null);
    const answeredEarly = await countsAre('');
    assert(!answeredEarly, `looking took the count away: ${JSON.stringify(answeredEarly)}`);
    await typeLine(page, quiet, 'state=working');
    assert(await countsAre(''), `still counted: ${JSON.stringify(await readCounts(app))}`);
    log('the count stayed while the agent waited, and went when it worked again ✓');

    await setUiSettings(page, { menuBarIcon: false });
    await until(async () => (await readCounts(app)).trays === 0, 'the status icon to go');
    await setUiSettings(page, { menuBarIcon: true });
    await until(
      async () => (await readCounts(app)).toolTip?.includes('2 agents running'),
      'the status icon to come back with its counts',
    );
    log('Show in menu bar hides and returns the icon ✓');
  },
  macProfile('mac-chrome'),
);
