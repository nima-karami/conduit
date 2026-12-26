import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  openAccountSettings,
  phase,
  pollUntil,
  profileDir,
  REPO,
  showRightView,
} from '../../harness.mjs';
import { dropNativeFiles, nativeDropPoint } from '../../helpers/native-file-drag-helpers.mjs';
import { secondEngineEditor } from '../../helpers/second-engine-editor.mjs';

function fixture(work) {
  const upload = join(profileDir('remote-tree-upload'), 'from-desktop.txt');
  writeFileSync(upload, 'Uploaded from this Desktop\n');
  copyFileSync(join(REPO, 'test/fixtures/sample.pdf'), join(work, 'peer.pdf'));
  writeFileSync(
    join(work, 'peer.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
  writeFileSync(join(work, 'move-me.txt'), 'Moved inside the second Engine\n');
  mkdirSync(join(work, 'destination'));
  return { upload };
}

async function run({ page, peer, data }) {
  await showRightView(page, 'files');
  const row = (name) => page.locator('#right-pane').getByRole('treeitem', { name, exact: true });

  phase('render a PDF and an image from the second Engine');
  await row('peer.pdf').click();
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector('.pdfview__canvas');
      return (
        canvas instanceof HTMLCanvasElement &&
        canvas.width > 0 &&
        canvas.height > 0 &&
        document.querySelector('.textLayer')?.textContent.toLowerCase().includes('conduit')
      );
    },
    null,
    { timeout: 20000 },
  );
  assert.match(await page.locator('.pdfview__pagetotal').textContent(), /\/\s*2/);
  await row('peer.png').click();
  await page.waitForFunction(
    () => {
      const image = document.querySelector('.image-viewer .imgstage__img');
      return (
        image instanceof HTMLImageElement && image.naturalWidth === 1 && image.naturalHeight === 1
      );
    },
    null,
    { timeout: 15000 },
  );

  phase('move a remote Explorer row with a direct tree drag');
  const folder = row('destination');
  await row('move-me.txt').dragTo(folder);
  const moved = join(peer.work, 'destination', 'move-me.txt');
  assert(
    await pollUntil(() => existsSync(moved), 15000),
    'The second Engine never received the move',
  );
  assert.equal(readFileSync(moved, 'utf8'), 'Moved inside the second Engine\n');
  assert(!existsSync(join(peer.work, 'move-me.txt')), 'Tree drag copied instead of moving');

  phase('upload a native Desktop file from the drop handler into the remote folder');
  await dropNativeFiles(page, [data.upload], await nativeDropPoint(folder));
  const uploaded = join(peer.work, 'destination', 'from-desktop.txt');
  assert(
    await pollUntil(() => existsSync(uploaded), 20000),
    'The second Engine never received the upload',
  );
  assert.equal(readFileSync(uploaded, 'utf8'), 'Uploaded from this Desktop\n');

  phase('open About and bundled release notes while signed in');
  await openAccountSettings(page);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'About', exact: true }).click();
  await settings.getByRole('button', { name: 'Release notes', exact: true }).click();
  await settings.locator('[data-release-notes="ready"]').waitFor({ timeout: 15000 });
}

let code = 0;
try {
  await secondEngineEditor('remote-editor-file-actions', { fixture, run });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
