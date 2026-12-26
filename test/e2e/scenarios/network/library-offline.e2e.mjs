// With Conduit Cloud stopped, Desktop's Library is this machine's saved copy, read only; when it is
// back the live one takes over without losing the open file or a draft.
// docs/specs/archive/2026-12-22-network-library.md §2.4.2
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { enrollTestPasskey } from '../../../integration/engine/live-network-passkey.ts';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { showAgents, showLibrary } from '../../helpers/dashboard.mjs';
import { peopleCloud } from '../../helpers/people-cloud.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

const listen = async (server, port) => {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
/** The Cloud behind a door that can be shut: down keeps everything it has, as an outage does. */
async function gatedCloud(dir) {
  const open = new Set();
  let behind;
  const gate = createServer((socket) => {
    const upstream = connect(behind, '127.0.0.1');
    for (const [end, other] of [
      [socket, upstream],
      [upstream, socket],
    ]) {
      open.add(end);
      end.on('error', () => other.destroy());
      end.on('close', () => {
        open.delete(end);
        other.destroy();
      });
      end.pipe(other);
    }
  });
  const port = await listen(gate, 0);
  const down = async () => {
    const closed = gate.listening ? once(gate, 'close') : undefined;
    if (closed) gate.close();
    for (const socket of open) socket.destroy();
    await closed;
  };
  const cloud = await peopleCloud(dir, null, 'github', false, undefined, {
    origin: `http://127.0.0.1:${port}`,
    deploy: (to) => {
      behind = to;
    },
    close: down,
  });
  return Object.assign(cloud, { down, up: () => listen(gate, port) });
}

let code = 0;
try {
  await twoEngines(
    'library-offline',
    async ({ page, cloud, owner, restartDesktop }) => {
      const cookie = cloud.signIn(owner.id);
      async function request(method, path, body) {
        const response = await fetch(`${cloud.origin}/v2/${path}`, {
          method,
          headers: { cookie, origin: cloud.origin, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const answer = await response.json();
        assert(answer.ok, `${method} ${path} returned ${answer.error}`);
        return answer.value;
      }
      const library = (method, path, body) =>
        request(method, `library/${owner.network}/${path}`, body);

      phase('publish two documents and wait until this machine has saved them');
      const key = await enrollTestPasskey(cloud.origin, cookie);
      const change = await library('POST', 'changes', {
        id: randomUUID(),
        base: 0,
        reason: 'Start the Library',
        files: ['alpha', 'beta'].map((name) => ({
          kind: 'put',
          path: `notes/${name}.md`,
          previous: null,
          content: { text: `The text of ${name}.` },
        })),
      });
      const { options } = await library('POST', `changes/${change.id}/approve-options`, {});
      await library('POST', `changes/${change.id}/approve`, {
        assertion: key.assertion(options),
      });
      const saved = () =>
        page.evaluate(() =>
          window.agentDeck.libraryCopy.copy({}).then(
            (copy) => copy?.entries.length ?? 0,
            () => 0,
          ),
        );
      assert(await pollUntil(async () => (await saved()) === 2, 45_000), 'No saved copy');

      const lastUpdated = page.getByText(/^Last updated /);
      const retry = page.getByRole('button', { name: 'Retry', exact: true });
      const edit = page.getByRole('button', { name: 'Edit', exact: true });
      const beta = page.getByRole('button', { name: 'beta.md', exact: true });
      const text = page.getByText('The text of beta.', { exact: true });
      await showLibrary(page);
      await edit.waitFor();

      phase('stop the Cloud, reopen Library and read an item');
      await cloud.down();
      await showAgents(page);
      await showLibrary(page);
      await visibleBox(page, lastUpdated, 'Last updated');
      await visibleBox(page, retry, 'Retry');
      await beta.click();
      await visibleBox(page, text, 'The text of the saved file');
      for (const name of ['Edit', 'Edit access', 'Add'])
        assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, name);

      phase('Retry fails quietly');
      await retry.click();
      await visibleBox(page, lastUpdated, 'Last updated after Retry');
      await visibleBox(page, text, 'The open file after Retry');
      assert.equal(await page.getByRole('alert').count(), 0);

      phase('capture the offline copy');
      const captures = process.env.CONDUIT_LIBRARY_CAPTURES;
      if (captures) mkdirSync(captures, { recursive: true });
      await visibleBox(page, lastUpdated, 'Last updated');
      if (captures) await page.screenshot({ path: `${captures}/library-offline.png` });

      phase('start the Cloud: the live Library returns by itself');
      await cloud.up();
      await lastUpdated.waitFor({ state: 'detached', timeout: 45_000 });
      await visibleBox(page, text, 'The open file, live again');
      await visibleBox(page, edit, 'Edit, live again');

      phase('a draft stays through an outage and can be sent after it');
      await edit.click();
      const dialog = page.getByRole('dialog', { name: 'Edit', exact: true });
      const content = dialog.getByRole('textbox', { name: 'Content' });
      await content.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('Typed before the outage.');
      const propose = dialog.getByRole('button', { name: 'Propose', exact: true });
      await visibleBox(page, propose, 'Propose');
      await cloud.down();
      await propose.waitFor({ state: 'detached', timeout: 45_000 });
      await content.click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type(' And during it.');
      const typed = 'Typed before the outage. And during it.';
      assert.equal(await content.inputValue(), typed);
      await cloud.up();
      await propose.waitFor({ timeout: 45_000 });
      assert.equal(await content.inputValue(), typed);
      await propose.click();
      const sent = await pollUntil(
        async () => (await library('GET', 'changes')).some((c) => c.state === 'pending'),
        30_000,
      );
      assert(sent, 'The draft was not sent');

      phase('restart the Desktop and its Engine while the Cloud is stopped, and read an item');
      await cloud.down();
      const again = await restartDesktop();
      await showLibrary(again.page);
      await visibleBox(again.page, again.page.getByText(/^Last updated /), 'Last updated');
      await again.page.getByRole('button', { name: 'beta.md', exact: true }).click();
      await visibleBox(
        again.page,
        again.page.getByText('The text of beta.', { exact: true }),
        'The saved text after a restart without the Cloud',
      );
      for (const name of ['Edit', 'Edit access', 'Add'])
        assert.equal(
          await again.page.getByRole('button', { name, exact: true }).count(),
          0,
          `${name} after the restart`,
        );

      phase('start the Cloud: the restarted Desktop gets the live Library');
      await cloud.up();
      await again.page.getByText(/^Last updated /).waitFor({ state: 'detached', timeout: 60_000 });
      await visibleBox(
        again.page,
        again.page.getByRole('button', { name: 'Edit', exact: true }),
        'Edit, live after the restart',
      );
    },
    { createCloud: gatedCloud },
  );
  phase('PASS');
} catch (error) {
  code = 1;
  console.error(error);
}
await finishScenario(code);
