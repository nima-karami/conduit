/**
 * Closing the last window on a Mac keeps the app and its sessions (mac-app spec §3, criterion 6):
 * the Dock brings back the same session and shell process, with "restore sessions" on and off.
 * Closing one of two windows still ends that window's sessions, and only those.
 */
import { answerQuitAsks, assert, hcTerminalOf, openSession, runScenario } from './harness.mjs';
import {
  clickDock,
  closeWindow,
  fixtureRoot,
  macProfile,
  makeFolder,
  nextWindow,
  readyPage,
  setServerSetting,
  shellPid,
  until,
  waitForSession,
  windowCount,
} from './mac-app-helpers.mjs';
import { isAlive, sessionTerminalGone } from './tray-helpers.mjs';

await runScenario(
  'mac-last-window',
  async ({ app, page: first, userDataDir, log }) => {
    const root = fixtureRoot('mac-last-window');
    let page = await readyPage(first);
    const kept = await openSession(page, { path: makeFolder(root, 'kept') });
    const pid = await shellPid(page, kept);

    for (const restoreSessions of [true, false]) {
      const how = `restore sessions ${restoreSessions ? 'on' : 'off'}`;
      await setServerSetting(page, { restoreSessions });
      await closeWindow(app, page);
      // Nothing here answers a close question, so one about stopping agents would time this out.
      await windowCount(app, 0);
      assert(isAlive(pid), `${how}: closing the last window ended the shell`);
      assert(
        hcTerminalOf(userDataDir, kept),
        `${how}: closing the last window removed the session`,
      );

      page = await nextWindow(app, () => clickDock(app));
      await waitForSession(page, kept);
      const now = await shellPid(page, kept);
      assert(now === pid, `${how}: the shell is pid ${now}, it was ${pid}`);
      await windowCount(app, 1);
      log(`${how}: the Dock brought back session ${kept} with shell ${pid} ✓`);
    }

    const second = await nextWindow(app, () =>
      page.evaluate(() => window.agentDeck.post({ type: 'win:new' })),
    );
    const ended = await openSession(second, { path: makeFolder(root, 'ended') });
    const endedPid = await shellPid(second, ended);
    const answers = await answerQuitAsks(app, { proceed: true });
    await closeWindow(app, second);
    await windowCount(app, 1);
    assert(
      (await answers.asks()).some((a) => a.reason === 'windowClose'),
      'closing one of two windows with a running shell should ask first',
    );
    await until(
      () => sessionTerminalGone(userDataDir, ended),
      "the closed window's session to end",
    );
    await until(() => !isAlive(endedPid), "the closed window's shell to exit");
    const still = await shellPid(page, kept);
    assert(still === pid, `the other window's shell is pid ${still}, it was ${pid}`);
    log('closing one of two windows ended only its own session ✓');
  },
  macProfile('mac-last-window'),
);
