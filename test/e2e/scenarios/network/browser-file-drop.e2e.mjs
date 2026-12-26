import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishScenario, phase, pollUntil, profileDir, showRightView } from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

async function drops({ cloud, peer, directory }) {
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: 'Drop target',
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  const other = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: 'Other agent',
  });
  assert((await peer.c2.call('sessions.start', { sessionId: other.sessionId })).ok);
  assert(
    await pollUntil(
      async () =>
        (await directory()).sessions.filter((s) => [sessionId, other.sessionId].includes(s.session))
          .length === 2,
      30000,
    ),
  );
  const folder = join(profileDir('browser-file-drop-folder'), 'Browser folder');
  mkdirSync(join(folder, 'Nested', 'Empty'), { recursive: true });
  writeFileSync(join(folder, 'Nested', 'inside.txt'), 'nested contents');

  await webAccount(
    'browser-file-drop',
    async ({ page, login }) => {
      await login();
      const agents = page.getByRole('region', { name: 'Agents', exact: true });
      const agent = (name) => agents.getByRole('treeitem').filter({ hasText: name });
      await agent('Drop target').click();
      await showRightView(page, 'files');
      const explorer = page.locator('.rightpane__scroll--files:visible');
      await explorer.waitFor({ state: 'visible' });

      phase('queue a second drop and switch agents while the first is staging');
      const dropWhilePaused = (cancel) =>
        explorer.evaluate((target, shouldCancel) => {
          const original = Blob.prototype.arrayBuffer;
          Blob.prototype.arrayBuffer = function () {
            Blob.prototype.arrayBuffer = original;
            return new Promise((resolve) => {
              window.releaseDrop = () => resolve(original.call(this));
            });
          };
          const names = shouldCancel
            ? ['cancel-drop.txt']
            : ['first-queued.txt', 'second-queued.txt'];
          for (const name of names) {
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File([name], name));
            target.dispatchEvent(
              new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }),
            );
          }
        }, cancel);
      await dropWhilePaused(false);
      await page.waitForFunction(() => typeof window.releaseDrop === 'function');
      await page.locator('button[data-right-view="files"]').click();
      await explorer.waitFor({ state: 'hidden' });
      await showAgents(page);
      await agent('Other agent').click();
      await page.evaluate(() => {
        window.releaseDrop();
        delete window.releaseDrop;
      });
      for (const name of ['first-queued.txt', 'second-queued.txt']) {
        const path = join(peer.work, name);
        assert(await pollUntil(() => existsSync(path), 20000), name);
        assert.equal(readFileSync(path, 'utf8'), name);
      }

      phase('cancel a staged file and wait for the engine to remove it');
      await showAgents(page);
      await agent('Drop target').click();
      await showRightView(page, 'files');
      await dropWhilePaused(true);
      await page.waitForFunction(() => typeof window.releaseDrop === 'function');
      const hasStage = () =>
        readdirSync(peer.work).some(
          (name) => name.startsWith('.conduit-moving-') || name.startsWith('.conduit-upload-'),
        );
      assert(hasStage(), 'file is staged before cancellation');
      await page.getByRole('button', { name: 'Cancel uploads' }).click();
      assert(
        await pollUntil(() => !hasStage(), 20000),
        'staging cleared while the browser read is paused',
      );
      await page.evaluate(() => window.releaseDrop());
      assert(!existsSync(join(peer.work, 'cancel-drop.txt')));

      phase('drop thirty files onto the browser file tree');
      await explorer.evaluate((target) => {
        const dataTransfer = new DataTransfer();
        for (let i = 0; i < 30; i++)
          dataTransfer.items.add(new File([`contents ${i}`], `browser-drop-${i}.txt`));
        target.dispatchEvent(
          new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }),
        );
      });
      assert(
        await pollUntil(() => existsSync(join(peer.work, 'browser-drop-29.txt')), 45000),
        'The final file arrived',
      );
      for (let i = 0; i < 30; i++)
        assert.equal(
          readFileSync(join(peer.work, `browser-drop-${i}.txt`), 'utf8'),
          `contents ${i}`,
        );

      phase('drop an actual folder through Chromium’s file drag path');
      const targetFolder = explorer.locator('.files-section').first();
      const box = await targetFolder.boundingBox();
      await explorer.evaluate(() => {
        window.__fileDropTrace = [];
        for (const type of ['dragenter', 'dragover', 'drop']) {
          document.addEventListener(
            type,
            (event) => {
              const transfer = event.dataTransfer;
              window.__fileDropTrace.push({
                type,
                target: event.target.className,
                types: Array.from(transfer.types),
                files: Array.from(transfer.files).map((file) => file.name),
                entries: Array.from(transfer.items).map((item) => {
                  const entry = item.webkitGetAsEntry?.();
                  return entry && [entry.name, entry.isDirectory];
                }),
              });
            },
            { once: true, capture: true },
          );
        }
      });
      assert(box);
      const client = await page.context().newCDPSession(page);
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + 10);
      const data = {
        items: [{ mimeType: 'text/plain', data: '' }],
        files: [folder],
        dragOperationsMask: 1,
      };
      for (const type of ['dragEnter', 'dragOver', 'drop'])
        await client.send('Input.dispatchDragEvent', { type, x, y, data });
      await client.detach();
      const inside = join(peer.work, 'Browser folder', 'Nested', 'inside.txt');
      const arrived = await pollUntil(() => existsSync(inside), 25000);
      assert(
        arrived,
        `The dropped folder arrived. Browser events: ${JSON.stringify(
          await page.evaluate(() => ({
            events: window.__fileDropTrace,
            body: document.body.innerText.slice(-240),
          })),
        )}`,
      );
      assert.equal(readFileSync(inside, 'utf8'), 'nested contents');
      assert.deepEqual(readdirSync(join(peer.work, 'Browser folder', 'Nested', 'Empty')), []);

      phase('keep both names when a dropped file collides');
      await explorer.evaluate((target) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File(['second version'], 'browser-drop-0.txt'));
        target.dispatchEvent(
          new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }),
        );
      });
      await page.getByRole('button', { name: 'Keep both' }).click();
      const renamed = join(peer.work, 'browser-drop-0 (1).txt');
      assert(await pollUntil(() => existsSync(renamed), 20000), 'The second file arrived');
      assert.equal(readFileSync(renamed, 'utf8'), 'second version');
      assert.equal(readFileSync(join(peer.work, 'browser-drop-0.txt'), 'utf8'), 'contents 0');
    },
    cloud,
  );
}

let code = 0;
try {
  await twoEngineDirectory('browser-file-drop', drops, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
