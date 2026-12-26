/**
 * The Mac update steps inside the app (mac-app spec §1, criteria 2 and 12): "ready" waits for macOS
 * to accept the download, an early click does nothing now or later, a refusal says so, and a failed
 * install brings the windows back.
 *
 * macOS's updater needs a signed app, so `autoUpdater` is replaced before the app starts
 * (mac-preload-helpers.mjs) and the scenario sends its events. A real download, signature check and
 * install are mac-signed-update.mjs.
 */
import { answerQuitAsks, assert, evaluateMain, openSession, runScenario } from '../../harness.mjs';
import {
  askShell,
  clickDock,
  closeWindow,
  fixtureRoot,
  hostCaughtUp,
  macProfile,
  makeFolder,
  nextWindow,
  readyPage,
  sameShell,
  until,
  waitForSession,
  windowCount,
} from '../../helpers/mac-app-helpers.mjs';

const CARD = '.update-card[data-update-toast]';
const REFUSAL =
  'Code signature at URL file:///e2e/Conduit.app/ did not pass validation: code failed to satisfy specified code requirement(s)';

/** An event of electron-updater, the library that checks and downloads. */
const fromUpdater = (app, event, info) =>
  evaluateMain(app, (_, [name, data]) => global.__conduitUpdater.emit(name, data), [event, info]);

/** An event of Electron's own updater, which is macOS's answer. */
const fromMacOS = (app, event, error) =>
  evaluateMain(
    app,
    ({ autoUpdater }, [name, message]) =>
      message === null ? autoUpdater.emit(name) : autoUpdater.emit(name, new Error(message)),
    [event, error ?? null],
  );

const installs = (app) => evaluateMain(app, () => global.__e2eMac.installs);

const cardIs = (page, state) =>
  page.locator(`${CARD}[data-update-state="${state}"]`).first().waitFor({
    state: 'visible',
    timeout: 10_000,
  });

const statuses = (page) => page.evaluate(() => window.__mac.updates.map((u) => u.status));

/** Offers `version` and downloads it, up to the point where macOS has yet to answer. */
async function download(app, page, version) {
  await fromUpdater(app, 'update-available', { version });
  await cardIs(page, 'available');
  await fromUpdater(app, 'update-downloaded', { version, downloadedFile: `/e2e/${version}.zip` });
  // Sent after it on the same channel, so a wrong "ready" would already be in the page's list.
  await fromUpdater(app, 'download-progress', { percent: 100 });
  await cardIs(page, 'downloading');
}

await runScenario(
  'mac-update',
  async ({ app, page: first, log }) => {
    let page = await readyPage(first);
    assert(
      await evaluateMain(app, () => typeof global.__conduitUpdater?.emit === 'function'),
      'CONDUIT_E2E_UPDATER did not start the updater in this unpackaged app (electron/updater.ts)',
    );
    const root = fixtureRoot('mac-update');
    const sid = await openSession(page, { path: makeFolder(root, 'first') });
    let shell = await askShell(page, sid);

    await download(app, page, '9.9.1');
    assert(!(await statuses(page)).includes('ready'), '"ready" showed before macOS accepted it');
    await page.evaluate(() => window.agentDeck.post({ type: 'updateRelaunch' }));
    await hostCaughtUp(page);
    assert((await page.evaluate(() => window.__mac.asks)) === 0, 'an early click asked to quit');
    assert((await installs(app)) === 0, 'an early click started an install');
    log('a click before macOS accepted the update did nothing ✓');

    await fromMacOS(app, 'error', REFUSAL);
    await cardIs(page, 'refused');
    const text = await page.locator(`${CARD} [role="status"]`).textContent();
    assert(text.includes('refused') && text.includes('9.9.1'), `refusal card: ${text}`);
    assert(!(await statuses(page)).includes('ready'), 'a refused update was shown as ready');
    log('a refusal says so and was never ready ✓');

    await download(app, page, '9.9.2');
    await fromMacOS(app, 'update-downloaded');
    await cardIs(page, 'ready');
    await hostCaughtUp(page);
    assert((await installs(app)) === 0, 'the early click installed once macOS accepted the update');
    log('"ready" followed macOS accepting the update ✓');

    const second = await nextWindow(app, () =>
      page.evaluate(() => window.agentDeck.post({ type: 'win:new' })),
    );
    const otherSid = await openSession(second, { path: makeFolder(root, 'second') });
    const otherShell = await askShell(second, otherSid);
    await answerQuitAsks(app, { proceed: true });
    const closed = [page, second].map((p) => p.waitForEvent('close', { timeout: 30_000 }));
    await page.locator(`${CARD} .update-card__action`).click();
    await Promise.all(closed);
    await until(async () => (await installs(app)) === 1, 'the install to be asked for');
    await windowCount(app, 2);
    const reopened = await until(() => {
      const pages = app.windows().filter((p) => !p.isClosed());
      return pages.length === 2 && pages;
    }, 'both windows to reopen');
    await Promise.all(reopened.map(readyPage));
    const ownerOf = async (id) => {
      for (const p of reopened) {
        if (await p.evaluate((s) => window.__sessions.some((x) => x.id === s), id)) return p;
      }
      return null;
    };
    const owner = await until(() => ownerOf(sid), 'the first session in a reopened window');
    const otherOwner = await until(() => ownerOf(otherSid), 'the second session in a window');
    assert(owner !== otherOwner, 'the sessions came back in one window instead of their own');
    shell = await sameShell(owner, sid, shell, 'the first window after a failed install');
    await sameShell(otherOwner, otherSid, otherShell, 'the second window after a failed install');
    await until(
      async () =>
        (
          await Promise.all(
            reopened.map((p) => p.locator(`${CARD}[data-update-state="error"]`).isVisible()),
          )
        ).some(Boolean),
      'a card about the failed install',
    );
    log('a failed install brought both windows back with their shells, and said so ✓');

    // Closing the other one first ends only its session; the last close must end none.
    await closeWindow(app, otherOwner);
    await windowCount(app, 1);
    await closeWindow(app, owner);
    await windowCount(app, 0);
    page = await nextWindow(app, () => clickDock(app));
    await waitForSession(page, sid);
    await sameShell(page, sid, shell, 'the window the Dock reopened');
    await hostCaughtUp(page);
    assert((await installs(app)) === 1, 'closing the last window started an install');
    log('closing the last window afterwards started no install ✓');
  },
  { ...macProfile('mac-update', { nativeUpdater: true }), env: { CONDUIT_E2E_UPDATER: '1' } },
);
