import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { callTool, startAgent } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';
import { checkRemoteAgent, checkStartedTerminal, chooseRemoteAgent } from './remote-start.mjs';

async function drive({ first, peer, local, remote, bName, directory, cloud }) {
  await webAccount(
    'cross-task-rows-owner',
    async ({ page, login }) => {
      await login();
      phase('C03: double-click Start in the browser and verify one agent');
      const dialog = await chooseRemoteAgent(page, bName);
      await dialog.getByRole('button', { name: 'Start', exact: true }).dblclick();
      await dialog.waitFor({ state: 'hidden' });
      const single = await checkRemoteAgent(peer, remote, directory);
      await checkStartedTerminal(page, single);
      await peer.c2.call('sessions.remove', { sessionId: single.session });
      console.log('C03 browser Start: exactly one Engine and directory session');

      phase('CG3: give two independent tasks in opposite directions');
      const leadA = await startAgent(first, [], 'First lead');
      const workerA = await startAgent(first, [], 'First worker');
      const leadB = await startAgent(peer, [], 'Second lead');
      const workerB = await startAgent(peer, [], 'Second worker');
      const agents = [leadA, workerA, leadB, workerB];
      assert(
        await pollUntil(async () => {
          const { sessions } = await directory();
          return agents.every(({ sessionId }) => sessions.some((row) => row.session === sessionId));
        }, 20000),
      );
      for (const [engine, lead, address] of [
        [first, leadA, `${workerB.sessionId}@${remote}`],
        [peer, leadB, `${workerA.sessionId}@${local}`],
      ]) {
        assert(
          await pollUntil(async () => {
            const listed = await callTool(engine, lead, 'list_sessions', {});
            return listed.sessions?.some(({ handle }) => handle === address);
          }, 15000),
          `The lead never saw ${address}`,
        );
      }
      const delegate = (engine, lead, to, text) =>
        callTool(engine, lead, 'send_message', {
          to: [to],
          body: text,
          requestId: randomUUID(),
          parentTask: 'none',
        });
      const a = await delegate(first, leadA, `${workerB.sessionId}@${remote}`, 'Check totals');
      const b = await delegate(peer, leadB, `${workerA.sessionId}@${local}`, 'Check dates');
      assert(a.task && b.task && a.task !== b.task, JSON.stringify([a, b]));
      const links = [
        [a.task, local, leadA.sessionId, remote, workerB.sessionId],
        [b.task, remote, leadB.sessionId, local, workerA.sessionId],
      ];
      assert(
        await pollUntil(async () => {
          const entries = (await directory()).connections.filter(
            ({ kind, state }) => kind === 'leads' && state === 'active',
          );
          return (
            entries.length === links.length &&
            links.every(([task, fromMachine, fromSession, toMachine, toSession]) =>
              entries.some(
                ({ task: id, from, to }) =>
                  id === task &&
                  from.machine === fromMachine &&
                  from.session === fromSession &&
                  to.machine === toMachine &&
                  to.session === toSession,
              ),
            )
          );
        }, 20000),
        'The directory did not list both lead and worker pairs',
      );
      const { content } = await showAgents(page);
      const row = (title) =>
        content.getByRole('treeitem').filter({
          has: page.locator('.agent-row__title').and(page.getByText(title, { exact: true })),
        });
      for (const title of ['First lead', 'Second lead']) {
        const badge = row(title).getByRole('img', { name: 'Connected to 1 agent', exact: true });
        await visibleBox(page, badge, `${title} has one connected agent`);
        assert.equal(await badge.textContent(), '1');
      }
      for (const title of ['First worker', 'Second worker']) {
        await row(title).waitFor({ state: 'visible' });
        assert.equal(await row(title).locator('.agent-row__connected').count(), 0);
      }

      phase('CG3: repeat each final report and verify it reached only its lead');
      const reportA = { task: a.task, text: 'Totals are ready', requestId: randomUUID() };
      const reportB = { task: b.task, text: 'Dates are ready', requestId: randomUUID() };
      for (const [engine, worker, report] of [
        [peer, workerB, reportA],
        [first, workerA, reportB],
      ]) {
        for (let repeat = 0; repeat < 2; repeat++) {
          const answer = await callTool(engine, worker, 'submit_worker_report', report);
          assert(!answer.error, JSON.stringify(answer));
        }
      }
      for (const [engine, lead, yes, no] of [
        [first, leadA, reportA.text, reportB.text],
        [peer, leadB, reportB.text, reportA.text],
      ]) {
        const messages = await pollUntil(async () => {
          const inbox = await callTool(engine, lead, 'read_inbox', { unread_only: false });
          return inbox.messages.some((message) => message.body.includes(yes)) && inbox.messages;
        }, 15000);
        assert(messages, `The report did not arrive: ${yes}`);
        assert.equal(messages.filter((message) => message.body.includes(yes)).length, 1);
        assert(!messages.some((message) => message.body.includes(no)));
      }
      console.log('CG3 two browser counts of one, and one report to each intended lead');
    },
    cloud,
  );
}

let code = 0;
try {
  await twoEngineDirectory('cross-task-rows', drive, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
