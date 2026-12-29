/** What the answer-question scenarios share: an agent on the second computer that asks, and the
 *  Desktop, browser and guest that may be asked. */
import assert from 'node:assert/strict';
import { getSpyCalls, openNeedsYou, pollUntil, setWindowFocus, spyMain } from '../harness.mjs';
import { agentRecords, callTool, startAgent } from './net-helpers.mjs';
import { withSharedMachine } from './people.mjs';
import { visibleBox } from './visible-box.mjs';
import { webAccount, webCloud } from './web-account.mjs';

export const AGENT = 'Release notes';

/** Runs `steps` with nothing of the asking agent open anywhere. */
export function questionElsewhere(label, steps) {
  return withSharedMachine(
    label,
    async (fixture) => {
      const { app, peer, cloud } = fixture;
      await spyMain(app, [{ api: 'Notification' }]);
      await setWindowFocus(app, false);
      const until = async (what, check) => assert(await pollUntil(check, 45000), what);
      const notified = async () =>
        (await getSpyCalls(app))
          .filter((call) => call.api === 'Notification')
          .map((call) => call.args[0].body);

      // Started first, so the notice has to pick its agent and not just whichever comes first.
      await startAgent(peer, [], 'Another');
      const agent = await startAgent(peer, [], AGENT);
      const results = () => agentRecords(peer, agent.sessionId, 'RESULT');
      /** Calls the tool and returns what the agent hears, once it does. */
      async function asks(args, tool = 'request_input') {
        const before = results().length;
        await callTool(peer, agent, tool, args, { waitForResult: false });
        return async () => {
          await until(`The agent's ${tool} never returned`, () => results().length > before);
          return results()[before].result;
        };
      }
      const row = (on, title) =>
        on.locator('.needs-dialog .needs-list [role="option"]').filter({ hasText: title });
      const question = (on) => on.locator('.reqtpl');
      /** One click on the bell's row has to show the question itself. */
      async function fromBell(on, title) {
        await openNeedsYou(on);
        await row(on, title).click();
        await visibleBox(
          on,
          question(on).getByText(title, { exact: true }),
          `${title} after one click`,
        );
        return question(on);
      }
      async function send(open) {
        const button = open.getByRole('button', { name: 'Send', exact: true });
        await until(
          'Send stayed guarded',
          async () =>
            (await button.getAttribute('aria-disabled')) !== 'true' && (await button.isEnabled()),
        );
        await button.click();
      }
      const gone = async (on) =>
        on.locator('.needs-bell .topbar__badge').waitFor({ state: 'detached' });
      async function answeredInHistory(on, title) {
        await openNeedsYou(on);
        await on
          .locator('.needs-dialog')
          .getByRole('button', { name: 'History', exact: true })
          .click();
        await visibleBox(
          on,
          on
            .locator('.needs-dialog .needs-history .attention-row__open')
            .filter({ hasText: title }),
          `${title} in History`,
        );
        assert.equal(
          await on.locator('.needs-history .attention-row').filter({ hasText: title }).count(),
          1,
        );
        assert.equal(await row(on, title).count(), 0);
        await on
          .locator('.needs-dialog')
          .getByRole('button', { name: 'History', exact: true })
          .click();
        await on.keyboard.press('Escape');
        await on.locator('.needs-dialog').waitFor({ state: 'hidden' });
      }

      await webAccount(
        label,
        async ({ page: browser, login }) => {
          await login();
          await steps({
            ...fixture,
            browser,
            until,
            notified,
            asks,
            row,
            question,
            fromBell,
            send,
            gone,
            answeredInHistory,
          });
        },
        cloud,
      );
    },
    { createCloud: webCloud },
  );
}
