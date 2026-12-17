import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assert, phase, pollUntil, REPO, runScenario, windowsOnlyScenario } from './harness.mjs';
import { addSshMachine, appServerClient } from './net-app-helpers.mjs';
import { linkView, startAgent, startServer } from './net-helpers.mjs';
import { matchesMessage, seamOut, waitForMessage } from './tray-helpers.mjs';

const NAME = 'net-remote-alerts';
const WAIT_MS = 30_000;
const FAKE_SSH = join(REPO, 'test', 'e2e', 'fixtures', 'fake-ssh.cjs');

async function recordNotifications(app) {
  await app.evaluate((electron) => {
    const window = electron.BrowserWindow.getAllWindows()[0];
    const focus = window.focus.bind(window);
    globalThis.__remoteAlertFocuses = 0;
    window.focus = () => {
      globalThis.__remoteAlertFocuses++;
      focus();
    };
    globalThis.__remoteAlerts = [];
    class Recorder {
      static isSupported() {
        return true;
      }

      constructor(options) {
        this.options = options;
      }

      on(event, listener) {
        if (event === 'click') this.click = listener;
        return this;
      }

      show() {
        globalThis.__remoteAlerts.push({ options: this.options, click: this.click });
      }
    }
    Object.defineProperty(electron, 'Notification', { configurable: true, value: Recorder });
  });
}

const bodies = (app) =>
  app.evaluate(() => globalThis.__remoteAlerts.map(({ options }) => options.body));

async function eventually(description, check) {
  assert(await pollUntil(check, WAIT_MS, 100), `timed out waiting for ${description}`);
}

async function onScreen(page, locator, name) {
  await locator.waitFor({ state: 'visible', timeout: WAIT_MS });
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const box = await locator.boundingBox();
  assert(box, `${name} has no bounding box`);
  const withinWidth = box.x >= 0 && box.x + box.width <= viewport.width + 1;
  const withinHeight = box.y >= 0 && box.y + box.height <= viewport.height + 1;
  assert(withinWidth && withinHeight, `${name} is outside the window: ${JSON.stringify(box)}`);
}

await windowsOnlyScenario(NAME, 'Windows tray helper');

await runScenario(
  NAME,
  async ({ app, page, userDataDir }) => {
    const a = await appServerClient(userDataDir);
    let b;
    let barrier;
    try {
      await recordNotifications(app);
      b = await startServer('alerts');
      const { bId, bName } = await addSshMachine(a, b, WAIT_MS);
      const remote = await startAgent(b);
      const send = (data) =>
        b.c2.notify('term.input', {
          sessionId: remote.sessionId,
          generation: remote.generation,
          data: `${data}\r`,
        });
      const snapshot = async () => (await linkView(a, bId))?.snapshot;
      const agent = async () =>
        (await snapshot())?.sessions.find(({ sessionId }) => sessionId === remote.sessionId);
      const tray = (count, after = 0) =>
        waitForMessage(
          userDataDir,
          'out',
          (message) => {
            if (message.type !== 'view' || message.view.visible !== count > 0) return false;
            const tooltip = message.view.tooltip;
            return (
              tooltip.includes('0 agents running') &&
              (count === 1 ? tooltip.includes('1 needs you') : !/\bneeds? you\b/i.test(tooltip))
            );
          },
          WAIT_MS,
          after,
        );

      phase('A remote finish raises one notification whose click focuses the remote terminal');
      await eventually('the initial remote snapshot', async () => !!(await agent()));
      const initial = (await agent()).completions;
      send('busy 9000');
      await eventually('the new completion', async () => (await agent())?.completions > initial);
      const finished = `${(await agent()).label} finished on ${bName}`;
      await eventually('the remote completion notification', async () =>
        (await bodies(app)).includes(finished),
      );
      assert(
        (await bodies(app)).filter((body) => body === finished).length === 1,
        'duplicate finish notification',
      );
      const focused = await app.evaluate((_, body) => {
        const before = globalThis.__remoteAlertFocuses;
        globalThis.__remoteAlerts.find((entry) => entry.options.body === body).click();
        return globalThis.__remoteAlertFocuses === before + 1;
      }, finished);
      assert(focused, 'click did not focus the app window');
      const pane = page.locator('.remote-pane');
      await onScreen(page, pane.locator('.xterm'), 'remote terminal');
      await page.waitForFunction(
        () => document.activeElement?.closest('.remote-pane .xterm'),
        null,
        {
          timeout: WAIT_MS,
        },
      );
      const row = page.locator(`[data-remote-id="remote:${bId}:${remote.sessionId}"]`);
      assert(
        (await row.getAttribute('aria-selected')) === 'true',
        'the wrong remote session opened',
      );

      phase('A request stays open across a reconnect and counts once in the tray');
      const request = (title) =>
        send(`call request_input ${JSON.stringify({ kind: 'confirm', title, wait_s: 180 })}`);
      const waitForRequest = (title) =>
        eventually(`remote snapshot request ${title}`, async () =>
          (await snapshot())?.requests.some((item) => item.summary === title),
        );
      const title = 'Approve this build?';
      request(title);
      await waitForRequest(title);
      let trayEntry = await tray(1);
      await waitForMessage(
        userDataDir,
        'in',
        (message) => message.type === 'shown',
        WAIT_MS,
        trayEntry.next,
      );
      const approval = `${(await agent()).label} needs your approval on ${bName}`;
      await eventually('the approval notification', async () =>
        (await bodies(app)).includes(approval),
      );

      const beforeReconnect = (await snapshot()).seq;
      const notificationCount = (await bodies(app)).length;
      const disconnected = await a.call('machines.disconnect', { machine: bId });
      assert(disconnected.ok, `disconnect failed: ${JSON.stringify(disconnected)}`);
      trayEntry = await tray(0, trayEntry.next);
      const reconnected = await a.call('machines.connect', { machine: bId });
      assert(reconnected.ok, `reconnect failed: ${JSON.stringify(reconnected)}`);
      await eventually(
        'a fresh snapshot on reconnect',
        async () => (await snapshot())?.seq > beforeReconnect,
      );
      trayEntry = await tray(1, trayEntry.next);
      assert((await bodies(app)).length === notificationCount, 'reconnect replayed an alert');

      phase('Mouse and keyboard mute alerts without changing the remote row');
      await page.getByRole('treeitem', { name: `${bName}, connected`, exact: true }).click();
      const mute = page.getByRole('switch', { name: 'Mute alerts', exact: true });
      await mute.scrollIntoViewIfNeeded();
      await onScreen(page, mute, 'mute switch');
      const stored = (value) =>
        eventually(
          `stored mute value ${value}`,
          async () => ((await linkView(a, bId))?.alertsMuted === true) === value,
        );
      await mute.click();
      await stored(true);
      trayEntry = await tray(0, trayEntry.next);
      await eventually('the mute switch to confirm the saved value', () => mute.isEnabled());
      await mute.press('Space');
      await stored(false);
      trayEntry = await tray(1, trayEntry.next);
      await eventually('the mute switch to confirm the saved value', () => mute.isEnabled());
      await mute.press('Space');
      await stored(true);
      trayEntry = await tray(0, trayEntry.next);

      const mutedTitle = 'Approve the next build?';
      request(mutedTitle);
      await waitForRequest(mutedTitle);
      send('permit');
      await eventually(
        'the linked session blocks at a prompt',
        async () => (await agent())?.attention.attentionReason === 'blocked',
      );
      await eventually('the remote row still needs you', async () =>
        /needs you/i.test(`${await row.getAttribute('aria-label')} ${await row.textContent()}`),
      );
      // A separate completion crosses the delayed block window while the first machine stays muted.
      const barrierName = 'fake-alert-barrier';
      barrier = await startServer('alerts-barrier');
      const addedBarrier = await a.call('link.sshAdd', {
        ssh: {
          target: barrierName,
          node: process.execPath,
          mainJs: join(REPO, 'out', 'server', 'main.js'),
          userData: barrier.userData,
        },
      });
      assert(addedBarrier.ok, `barrier link failed: ${JSON.stringify(addedBarrier)}`);
      const quietAgent = await startAgent(barrier);
      await eventually('the barrier session snapshot', async () =>
        (await linkView(a, addedBarrier.machineId))?.snapshot?.sessions.some(
          ({ sessionId }) => sessionId === quietAgent.sessionId,
        ),
      );
      barrier.c2.notify('term.input', {
        sessionId: quietAgent.sessionId,
        generation: quietAgent.generation,
        data: 'busy 9000\r',
      });
      await eventually('a later notification from the unmuted machine', async () =>
        (await bodies(app)).some((body) => body.endsWith(` finished on ${barrierName}`)),
      );
      const noticesOnB = (await bodies(app)).filter((body) => body.endsWith(` on ${bName}`));
      assert(noticesOnB.length === notificationCount, 'a muted machine raised a delayed alert');
      const trayLog = await readFile(seamOut(userDataDir), 'utf8');
      const alertsWhileMuted = trayLog
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(trayEntry.next)
        .some((line) =>
          matchesMessage(
            line,
            'out',
            (message) => message.type === 'view' && /\bneeds? you\b/i.test(message.view.tooltip),
          ),
        );
      assert(!alertsWhileMuted, 'a muted request raised the tray count');

      phase('A notification for a removed session opens its machine page');
      await b.c2.call('sessions.remove', { sessionId: remote.sessionId });
      await row.waitFor({ state: 'detached', timeout: WAIT_MS });
      const barrierRow = page.locator(
        `[data-remote-id="remote:${addedBarrier.machineId}:${quietAgent.sessionId}"]`,
      );
      await barrierRow.click();
      await pane.locator('.xterm').waitFor({ state: 'visible', timeout: WAIT_MS });
      await app.evaluate((_, body) => {
        globalThis.__remoteAlerts.find((entry) => entry.options.body === body).click();
      }, finished);
      await page
        .locator('.link-page')
        .getByRole('heading', { name: bName, exact: true })
        .waitFor({ timeout: WAIT_MS });
      assert(
        (await barrierRow.getAttribute('aria-selected')) === 'true',
        'the current session selection changed',
      );
    } finally {
      a.close();
      await Promise.all([b?.stop(), barrier?.stop()]);
    }
  },
  {
    openFolder: false,
    env: {
      ...process.env,
      CONDUIT_SSH_PATH: process.execPath,
      CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([FAKE_SSH]),
    },
  },
);
