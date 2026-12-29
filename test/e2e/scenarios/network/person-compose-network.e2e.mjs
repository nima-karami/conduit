import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  fixtureMkdtemp,
  phase,
  pollUntil,
  REPO,
  showRightView,
} from '../../harness.mjs';
import { openMachine, runningAgent } from '../../helpers/dashboard.mjs';
import { agentRecords, callTool, startAgent } from '../../helpers/net-helpers.mjs';
import { withSharedMachine } from '../../helpers/people.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const title = 'Attachment reader';
const themes = ['liquid-night'];
const evidence = join(REPO, '.autoloop', 'person-compose-qa', 'evidence');
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function editor(page) {
  await page
    .getByRole('radiogroup', { name: 'View', exact: true })
    .getByRole('radio', { name: 'Editor', exact: true })
    .click();
  await showRightView(page, 'messages');
}

async function dropFile(page, target, file) {
  const box = await target.boundingBox();
  assert(box);
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.mouse.move(x, y);
  const devtools = await page.context().newCDPSession(page);
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await devtools.send('Input.dispatchDragEvent', {
        type,
        x,
        y,
        data: { items: [], files: [file], dragOperationsMask: 1 },
      });
    }
  } finally {
    await devtools.detach();
  }
}

async function send(page, surface, peer, bName) {
  await editor(page);
  const fixture = fixtureMkdtemp('compose-files-');
  const first = join(fixture, 'picked.txt');
  const second = join(fixture, 'dropped.txt');
  writeFileSync(first, 'File chosen in the picker.');
  writeFileSync(second, 'File dropped in the composer.');
  const form = page.locator('.mcpmsg-compose');
  for (const id of themes) {
    phase(`${surface}: search, attach two files, send, and read both through MCP`);
    // A session gets one notice per 30 s, so each send has its own reader.
    const name = `Reader ${surface} ${id}`;
    const agent = await startAgent(peer, [], name);
    await button(page, 'New message').click();
    const search = form.getByRole('searchbox', { name: 'Search recipients' });
    await search.click();
    await page.keyboard.type(bName);
    const recipient = form.getByRole('checkbox', { name: new RegExp(`${name}.*${bName}`) });
    await recipient.check();
    const choosing = page.waitForEvent('filechooser');
    await button(form, 'Attach files').click();
    await (await choosing).setFiles(first);
    await form.getByRole('button', { name: 'Remove attachment picked.txt' }).waitFor();
    await dropFile(page, form.getByRole('textbox', { name: 'Message', exact: true }), second);
    await form.getByRole('button', { name: 'Remove attachment dropped.txt' }).waitFor();
    const marker = `Compose QA ${surface} ${id}`;
    await form.getByRole('textbox', { name: 'Message', exact: true }).click();
    await page.keyboard.type(marker);
    await page.screenshot({ path: join(evidence, `${surface}-${id}.png`) });
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.keyboard.press('ControlOrMeta+Enter');
    await form.waitFor({ state: 'detached' });
    // Raw C2 keys can interrupt a notice while it is waiting for Enter.
    const received = await pollUntil(
      () =>
        agentRecords(peer, agent.sessionId, 'INBOX')
          .flatMap((entry) => entry.result?.messages ?? [])
          .find((row) => row.body.includes(marker)),
      15000,
    );
    assert(received, `${marker} never reached the agent`);
    assert.deepEqual(
      received.attachments.map(({ name }) => name),
      ['picked.txt', 'dropped.txt'],
    );
    for (const [attachment, expected] of [
      [received.attachments[0], 'File chosen in the picker.'],
      [received.attachments[1], 'File dropped in the composer.'],
    ]) {
      const answer = await callTool(peer, agent, 'read_attachment', {
        message_id: received.message_id,
        attachment_id: attachment.attachment_id,
      });
      assert.equal(answer.text, expected);
    }
    const after = await callTool(peer, agent, 'read_inbox', { unread_only: false });
    assert.equal(after.messages.filter((row) => row.body.includes(marker)).length, 1);
    console.log(`${marker}: read_inbox and both attachment reads passed`);
    await peer.c2.call('sessions.remove', { sessionId: agent.sessionId });
  }
}

async function receipts({ page, guest, cloud, peer, bName, owner, remote, directory }) {
  const grant = async (level) => {
    const result = await page.evaluate(
      ({ network, to, machine, level }) =>
        window.agentDeck.network.invoke({
          op: 'cloud',
          route: 'PUT grants',
          request: {
            body: { network, to, on: { kind: 'machine', id: machine }, level, agentsToo: false },
          },
        }),
      { network: owner.network, to: guest.person.id, machine: remote, level },
    );
    assert(result.ok, JSON.stringify(result));
  };
  await grant('control');
  assert(
    await pollUntil(
      async () =>
        (await guest.directory()).sessions.some(
          (row) => row.title === title && row.access === 'control',
        ),
      20000,
    ),
  );
  await webAccount(
    'person-compose-guest',
    async ({ page: browser, login }) => {
      await login();
      const senders = [
        ['desktop', guest.page],
        ['browser', browser],
      ];
      for (const [, tab] of senders) await editor(tab);
      await peer.restart(async () => {
        phase('queue from two client devices while the recipient Engine is stopped');
        for (const [surface, tab] of senders) {
          await button(tab, 'New message').click();
          const compose = tab.locator('.mcpmsg-compose');
          await compose.getByRole('checkbox', { name: new RegExp(`${title}.*${bName}`) }).check();
          await compose
            .getByRole('textbox', { name: 'Message', exact: true })
            .fill(`Refused after queueing from ${surface}`);
          assert(
            (await directory()).machines.some((row) => row.id === remote && row.online),
            `Queue from ${surface} while the directory still shows its last online presence`,
          );
          await tab.keyboard.press('ControlOrMeta+Enter');
          await compose.waitFor({ state: 'detached' });
          await tab.getByText(`Waiting for ${bName}`, { exact: true }).waitFor();
          assert.equal(await tab.getByText('Something went wrong', { exact: true }).count(), 0);
          const selectedTheme = await tab.locator('html').getAttribute('data-theme');
          await tab.screenshot({ path: join(evidence, `${surface}-waiting-${selectedTheme}.png`) });
        }
        for (const [surface, tab] of senders)
          for (const id of themes) {
            await tab.getByText(`Waiting for ${bName}`, { exact: true }).waitFor();
            await tab.screenshot({ path: join(evidence, `${surface}-waiting-${id}.png`) });
          }
        phase('remove Control before the receiving Engine returns');
        await grant('view');
      });
      for (const [surface, tab] of senders)
        for (const id of themes) {
          // The row also carries the message's text, so its own text is more than the status line.
          await tab
            .getByRole('list', { name: 'Message delivery' })
            .getByRole('listitem')
            .filter({ hasText: `Not sent to ${title}` })
            .waitFor({ timeout: 60000 });
          assert.equal(
            await tab.locator('.still-water__under').count(),
            0,
            `${surface} still loads`,
          );
          await tab.screenshot({ path: join(evidence, `${surface}-refused-${id}.png`) });
        }
    },
    cloud,
    'Sam',
  );
}

let code = 0;
try {
  mkdirSync(evidence, { recursive: true });
  await withSharedMachine(
    'person-compose-network',
    async (fixture) => {
      const { page, guest, cloud, peer, bName } = fixture;
      await startAgent(peer, [], title);
      if (process.env.CONDUIT_COMPOSE_RECEIPTS_ONLY !== '1') {
        await send(page, 'desktop', peer, bName);
        await webAccount(
          'person-compose-owner',
          async ({ page, login }) => {
            await login();
            await send(page, 'browser', peer, bName);
          },
          cloud,
        );
        phase('the View-only guest can see the agent but has no New message action');
        async function viewOnly(page) {
          await page
            .getByRole('radiogroup', { name: 'View', exact: true })
            .getByRole('radio', { name: 'Dashboard', exact: true })
            .click();
          await page
            .getByRole('navigation', { name: 'Dashboard' })
            .getByRole('button', { name: /^Machines\b/ })
            .click();
          await openMachine(page, bName);
          await runningAgent(page, title).waitFor();
          await editor(page);
          assert.equal(await button(page, 'New message').count(), 0);
        }
        await viewOnly(guest.page);
        await webAccount(
          'person-compose-viewer',
          async ({ page, login }) => {
            await login();
            await viewOnly(page);
          },
          cloud,
          'Sam',
        );
      }
      await receipts(fixture);
    },
    { createCloud: webCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
