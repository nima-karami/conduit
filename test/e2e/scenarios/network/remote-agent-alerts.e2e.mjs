// An agent on the second computer asks: this Desktop notifies once and counts it as its bell does, and
// lets both go when the question is answered in the browser. A question the second computer's agent asks
// a third one alerts here too, and is answered from this bell.
import assert from 'node:assert/strict';
import {
  evaluateMain,
  finishScenario,
  getSpyCalls,
  openNeedsYou,
  phase,
  pollUntil,
  setWindowFocus,
  spyMain,
} from '../../harness.mjs';
import { answerQuestion, askingAgent } from '../../helpers/asking-agent.mjs';
import { callTool, startAgent } from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const BODY = 'Release notes on Second computer is waiting';
const THIRD = 'Third computer';
const ELSEWHERE = `A question is waiting on ${THIRD}`;

/** Lets an agent start terminals, or has a machine ask first; as shipped both refuse. */
async function terminals(server, point, decision) {
  await server.c2.call('ui.presence', {
    windows: [
      {
        windowId: 1,
        focused: true,
        ready: true,
        visibleSessionIds: [],
        ownedSessionIds: point.sessionId ? [point.sessionId] : [],
      },
    ],
  });
  const { editToken } = (await server.c2.call('events.subscribe')).mcp.policy;
  const exception = {
    tool: 'open_terminal',
    scope: { kind: 'anywhere' },
    rule: { decision, when: 'always' },
  };
  const saved = await server.c2.call('mcp.fromRenderer', {
    windowId: 1,
    message: {
      type: 'mcp:saveAssignment',
      requestId: 2,
      point,
      assignment: { profileId: 'worker', onScreenOnly: false, exceptions: [exception] },
      expectedToken: editToken,
    },
  });
  assert(saved.reply?.result?.ok, JSON.stringify(saved.reply));
}

let code = 0;
try {
  await twoEngines(
    'remote-agent-alerts',
    async (fixture) => {
      const { app, page, cloud } = fixture;
      await spyMain(app, [{ api: 'Notification' }]);
      // Alerts are for a person who is looking elsewhere.
      await setWindowFocus(app, false);
      const bodies = async (api) =>
        (await getSpyCalls(app))
          .filter((call) => call.api === api)
          .map((call) => call.args[0].body);
      const counted = () => evaluateMain(app, () => globalThis.__conduitE2eCounts?.needsYou ?? 0);
      const until = async (what, check) => assert(await pollUntil(check, 45000), what);
      const bell = page.locator('.needs-bell .topbar__badge');
      const agent = await askingAgent(fixture);

      phase('its question notifies once, and the count is the bell’s');
      const first = await agent.ask(agent.typedThere, 'denied');
      await until('No notification', async () => (await bodies('Notification')).length > 0);
      await page.getByRole('button', { name: 'Needs you, 1', exact: true }).waitFor();
      await until('The count is not the bell’s', async () => (await counted()) === 1);

      phase('answered in the browser, the notification and both counts go');
      await webAccount(
        'remote-agent-alerts',
        async ({ page: browser, login }) => {
          await login();
          await openNeedsYou(browser);
          await browser.locator('.needs-dialog .needs-list [role="option"]').first().waitFor();
          await browser.keyboard.press('Escape');
          await answerQuestion(browser, 'Deny');
        },
        cloud,
      );
      assert.match(await first(), /denied/);
      await until('The notification stayed', async () =>
        (await bodies('NotificationClose')).includes(BODY),
      );
      await until('The count stayed', async () => (await counted()) === 0);
      await bell.waitFor({ state: 'detached' });
      assert.deepEqual(await bodies('Notification'), [BODY]);

      // Joined now, so that the next notice shows this computer has read it: what waits when a
      // machine first appears is not news.
      const third = await fixture.joinThird();
      phase('a click on the next one opens the agent');
      await agent.ask(agent.typedThere, 'clicked');
      await until('No second notification', async () => (await bodies('Notification')).length > 1);
      assert.equal(await page.locator('.xterm').count(), 0);
      await evaluateMain(app, (_, body) => globalThis.__notificationClicks.get(body)(), BODY);
      await page.locator('.xterm:visible').waitFor();

      phase('a question its agent asks a third computer alerts and counts here');
      // Clicking opened the first one, which still waits there; nothing else may be counted.
      await answerQuestion(page, 'Deny');
      await until('The count stayed', async () => (await counted()) === 0);
      const asker = await startAgent(fixture.peer, [], 'Deploy');
      await terminals(fixture.peer, { kind: 'session', sessionId: asker.sessionId }, 'allow');
      await terminals(third.peer, { kind: 'peer', machineId: fixture.remote }, 'ask');
      await setWindowFocus(app, false);
      await callTool(
        fixture.peer,
        asker,
        'open_terminal',
        { machine: THIRD, path: third.peer.work, command: 'bash' },
        { waitForResult: false },
      );
      await until('No notification for the third computer', async () =>
        (await bodies('Notification')).includes(ELSEWHERE),
      );
      await until('The count is not one', async () => (await counted()) === 1);
      await page.getByRole('button', { name: 'Needs you, 1', exact: true }).waitFor();

      phase('a click opens the bell, where it is answered');
      await evaluateMain(app, (_, body) => globalThis.__notificationClicks.get(body)(), ELSEWHERE);
      await page.locator('.needs-dialog .needs-row').first().click();
      const question = page.getByRole('region', { name: /^Permission request from / });
      await question.getByText('Run a program', { exact: true }).waitFor();
      await question.getByText(/^bash · /).waitFor();
      await question.getByRole('button', { name: 'Deny ▾', exact: true }).click();
      await question.getByRole('button', { name: 'Deny', exact: true }).click();
      await until('The notification stayed', async () =>
        (await bodies('NotificationClose')).includes(ELSEWHERE),
      );
      await until('The count stayed', async () => (await counted()) === 0);
      await bell.waitFor({ state: 'detached' });
      assert.equal((await bodies('Notification')).filter((body) => body === ELSEWHERE).length, 1);
    },
    { createCloud: webCloud, thirdName: THIRD },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
