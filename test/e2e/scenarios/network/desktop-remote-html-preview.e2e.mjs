import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateMain,
  finishScenario,
  fixtureMkdtemp,
  openSession,
  phase,
  pollUntil,
  showRightView,
} from '../../harness.mjs';
import { showAgents } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { G } from '../../helpers/split-editor-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { webCloud } from '../../helpers/web-account.mjs';

const title = 'Remote HTML preview';
const initial = 'Report on the second Engine';
const revised = 'Saved report on the second Engine';
const pageHtml =
  '<!doctype html><link rel="stylesheet" href="assets/style.css">' +
  '<main><h1>' +
  initial +
  '</h1><img src="assets/pixel.png"></main>' +
  '<script src="assets/report.js"></script>';
const script = String.raw`
document.body.dataset.script = 'ready';
window.previewTraffic = { started: false, done: false, bytes: 0 };
window.readPreviewAsset = async () => {
  const reply = await fetch('assets/payload.bin');
  if (!reply.ok) throw new Error('Preview asset returned ' + reply.status);
  const reader = reply.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    window.previewTraffic.started = true;
    window.previewTraffic.bytes += value.length;
  }
  window.previewTraffic.done = true;
};
`;

async function renderedState(app, url, expression) {
  return evaluateMain(
    app,
    async ({ webContents }, input) => {
      const guest = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL() === input.url);
      if (!guest) return null;
      let timer;
      try {
        return await Promise.race([
          guest.executeJavaScript(input.expression).catch(() => null),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), 1500);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    { url, expression },
  );
}

async function previewOnSecondEngine({ app, page, peer, remote, directory }) {
  const report = join(peer.work, 'report.html');
  const assets = join(peer.work, 'assets');
  const bytes = 7 * 1024 * 1024;
  mkdirSync(assets);
  writeFileSync(report, pageHtml);
  writeFileSync(join(peer.work, 'empty.html'), '');
  writeFileSync(join(assets, 'style.css'), 'h1 { color: rgb(9, 8, 7) }');
  writeFileSync(join(assets, 'report.js'), script);
  writeFileSync(join(assets, 'payload.bin'), Buffer.alloc(bytes, 37));
  writeFileSync(
    join(assets, 'pixel.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: title,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  assert(
    await pollUntil(
      async () => (await directory()).sessions.some((row) => row.session === sessionId),
      30000,
    ),
  );
  await observeTerminals(page);
  await showAgents(page);
  await page
    .getByRole('region', { name: 'Agents', exact: true })
    .getByRole('treeitem')
    .filter({ hasText: title })
    .click();
  await showRightView(page, 'files');

  phase('render HTML, relative CSS, JavaScript and image bytes from the second Engine');
  await page.locator('.filerow__name').getByText('report.html', { exact: true }).dblclick();
  const frame = page.locator('.htmlview__frame:visible').first();
  await frame.waitFor();
  assert.equal(
    await frame.evaluate((node) => getComputedStyle(node).backgroundColor),
    'rgb(255, 255, 255)',
  );
  const url = await frame.getAttribute('src');
  assert.match(url, /^conduit-preview:\/\/remote[a-z0-9]{25}\//);
  assert(
    await pollUntil(
      () =>
        renderedState(
          app,
          url,
          "document.body.dataset.script === 'ready' && document.images[0]?.naturalWidth === 1",
        ),
      15000,
    ),
  );
  assert.deepEqual(
    await renderedState(
      app,
      url,
      "({title: document.querySelector('h1').textContent, color: getComputedStyle(document.querySelector('h1')).color})",
    ),
    {
      title: initial,
      color: 'rgb(9, 8, 7)',
    },
  );

  phase('type in the Terminal while the preview reads a large remote asset');
  await page.getByRole('tab', { name: 'report.html' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Split Right', exact: true }).click();
  await page.locator(G(2)).waitFor();
  await page.locator(G(1) + ' button.tab[data-tabid="__terminal__"]').click();
  const splitFrame = page.locator(G(2) + ' .htmlview__frame');
  await splitFrame.waitFor();
  const splitUrl = await splitFrame.getAttribute('src');
  const terminal = page.locator('.xterm:visible').first();
  await terminal.waitFor();
  const take = page.getByRole('button', { name: 'Take control', exact: true });
  if (await take.isVisible()) await take.click();
  assert(
    await pollUntil(
      () => renderedState(app, splitUrl, "document.body.dataset.script === 'ready'"),
      15000,
    ),
  );
  await terminal.click();
  await renderedState(app, splitUrl, 'void window.readPreviewAsset()');
  assert(
    await pollUntil(
      () =>
        renderedState(
          app,
          splitUrl,
          'window.previewTraffic.started && !window.previewTraffic.done',
        ),
      15000,
    ),
  );
  const started = performance.now();
  await page.keyboard.insertText('during-preview');
  await page.waitForFunction(() =>
    Object.values(window.__terms ?? {}).some((term) => {
      const buffer = term.buffer.active;
      return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString())
        .join(' ')
        .includes('ECHO:during-preview');
    }),
  );
  const elapsed = Math.round(performance.now() - started);
  assert.equal(
    await renderedState(app, splitUrl, 'window.previewTraffic.done'),
    false,
    'The terminal must echo before the preview asset finishes (echo took ' + elapsed + ' ms)',
  );
  assert(
    await pollUntil(
      () =>
        renderedState(
          app,
          splitUrl,
          'window.previewTraffic.done && window.previewTraffic.bytes === ' + bytes,
        ),
      30000,
    ),
  );
  console.log(
    'Terminal echoed after ' + elapsed + ' ms, before ' + bytes + ' preview bytes completed.',
  );

  const right = page.locator(G(2));
  const rightFrame = right.locator('.htmlview__frame');
  /** `stale` is the alias a reload replaces: its guest still answers until the pane renders again. */
  const titleIs = (expected, stale) =>
    pollUntil(async () => {
      const current = await rightFrame.getAttribute('src', { timeout: 1200 }).catch(() => null);
      if (!current || current === stale) return false;
      return (
        (await renderedState(app, current, "document.querySelector('h1')?.textContent")) ===
        expected
      );
    }, 15000);

  phase('reload and view source from the remote guest menu');
  await rightFrame.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reload', exact: true }).click();
  assert(await titleIs(initial, splitUrl), 'Reload must mint a fresh preview alias');
  await rightFrame.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'View source', exact: true }).click();
  await right.locator('.monaco-editor .view-lines').first().waitFor();
  const expectedSource = pageHtml.replace(initial, revised);
  await page.evaluate(
    ({ original, expected }) => {
      const model = window.monaco.editor
        .getModels()
        .find((item) => item.uri.path.endsWith('/report.html') && item.getValue() === original);
      if (!model) throw Error('The remote file did not open with the expected source');
      model.applyEdits([{ range: model.getFullModelRange(), text: expected }]);
    },
    { original: pageHtml, expected: expectedSource },
  );
  phase('save edited remote HTML and reload the saved bytes');
  await right.locator('.viewer__toggle[title="View rendered"]').click();
  await right.getByRole('button', { name: 'Save and reload', exact: true }).click();
  assert(await pollUntil(() => readFileSync(report, 'utf8') === expectedSource, 15000));
  if (!(await titleIs(revised))) {
    const current = await rightFrame.getAttribute('src', { timeout: 1200 }).catch(() => null);
    const state = current
      ? await renderedState(app, current, 'document.body?.innerText.slice(0, 250)')
      : await right
          .locator('.docpanel')
          .innerText({ timeout: 1200 })
          .catch(() => null);
    assert.fail(
      'The preview did not show the acknowledged save: ' + JSON.stringify({ current, state }),
    );
  }
  phase('toggle source and rendered HTML');
  await right.locator('.viewer__toggle[title="View source"]').click();
  await right.locator('.monaco-editor').first().waitFor();
  await right.locator('.viewer__toggle[title="View rendered"]').click();
  assert(await titleIs(revised));

  phase('recover from a stopped preview renderer and from a failed navigation');
  let current = await rightFrame.getAttribute('src');
  await evaluateMain(
    app,
    ({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
      if (!guest) throw Error('The disposable preview guest is missing');
      guest.forcefullyCrashRenderer();
    },
    current,
  );
  await right.getByText('The preview stopped responding.', { exact: true }).waitFor();
  async function reload(label = 'Reload') {
    const stale = await rightFrame.getAttribute('src');
    await right.getByRole('button', { name: label, exact: true }).click();
    assert(await titleIs(revised, stale));
  }
  await reload();
  async function failedNavigation() {
    current = await rightFrame.getAttribute('src');
    const failure = await evaluateMain(
      app,
      ({ webContents }, url) => {
        const guest = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
        if (!guest) throw Error('The remote preview guest is missing');
        return guest.loadURL('https://[').catch((error) => error.code);
      },
      current,
    );
    assert.equal(failure, 'ERR_INVALID_URL');
    await right.getByText('This page didn’t load.', { exact: true }).waitFor();
  }
  await failedNavigation();
  await reload('Retry');
  await failedNavigation();
  await right.getByRole('button', { name: 'View source', exact: true }).click();
  await right.locator('.monaco-editor').first().waitFor();

  phase('open source from the empty remote preview fallback');
  await page.locator('.filerow__name').getByText('empty.html', { exact: true }).dblclick();
  const empty = page.locator('.docpanel').filter({ hasText: 'This file is empty.' });
  await empty.getByRole('button', { name: 'View source', exact: true }).click();
  await page.locator('.monaco-editor:visible').first().waitFor();

  phase('retire the active preview when remote access ends and reopen under a fresh alias');
  await page.locator('.filerow__name').getByText('report.html', { exact: true }).dblclick();
  const reopened = page.locator('.htmlview__frame:visible').first();
  const renderSource = page.locator('.viewer__toggle[title="View rendered"]:visible').first();
  await renderSource.or(reopened).first().waitFor();
  if (await renderSource.isVisible()) await renderSource.click();
  await reopened.waitFor();
  const previous = await reopened.getAttribute('src');
  assert((await peer.c2.call('machine.change', { set: 'remoteAccess', to: false })).ok);
  await reopened.waitFor({ state: 'hidden', timeout: 30000 });
  assert((await peer.c2.call('machine.change', { set: 'remoteAccess', to: true })).ok);
  assert(
    await pollUntil(async () => {
      const snapshot = await directory();
      return (
        snapshot.machines.some(
          (machine) => machine.id === remote && machine.online && machine.remoteAccess,
        ) && snapshot.sessions.some((row) => row.machine === remote && row.session === sessionId)
      );
    }, 30000),
    'The Cloud did not publish the returning Engine and its session',
  );
  await showAgents(page);
  const agent = page
    .getByRole('region', { name: 'Agents', exact: true })
    .getByRole('treeitem')
    .filter({ hasText: title });
  const files = page.locator('button[data-right-view="files"]');
  const returnedAt = Date.now();
  // The window hears of the change after the Cloud does. Until then a click only says that access is off.
  assert(
    await pollUntil(async () => {
      if (await files.isVisible()) return true;
      await agent.click();
      return pollUntil(() => files.isVisible(), 3000);
    }, 30000),
    'The agent did not open again after remote access came back',
  );
  console.log(`The agent opened again after ${Date.now() - returnedAt} ms.`);
  await showRightView(page, 'files');
  await page.locator('.filerow__name').getByText('report.html', { exact: true }).dblclick();
  await reopened.waitFor({ timeout: 30000 });
  const returned = await reopened.getAttribute('src');
  assert.notEqual(previous, returned, 'A returning preview reused its revoked origin');
  assert(
    await pollUntil(
      () =>
        renderedState(
          app,
          returned,
          "document.querySelector('h1')?.textContent === " + JSON.stringify(revised),
        ),
      15000,
    ),
  );

  phase('give a document on this Engine a separate local origin');
  // Outside the other computer's profile: its shell here would hold that profile at cleanup.
  const localRoot = fixtureMkdtemp('desktop-preview-origin-');
  writeFileSync(join(localRoot, 'local.html'), '<h1>Local desktop preview</h1>');
  await openSession(page, { path: localRoot.replaceAll('\\', '/') });
  await showRightView(page, 'files');
  await page.locator('.filerow__name').getByText('local.html', { exact: true }).click();
  const localFrame = page
    .locator('webview.htmlview__frame:not([src^="conduit-preview://remote"]):visible')
    .first();
  await localFrame.waitFor();
  const localUrl = await localFrame.getAttribute('src');
  assert.match(localUrl, /^conduit-preview:\/\/[0-9a-f]{32}\//);
  assert.notEqual(new URL(localUrl).host, new URL(url).host);
  assert(
    await pollUntil(
      () =>
        renderedState(
          app,
          localUrl,
          "document.querySelector('h1')?.textContent === 'Local desktop preview'",
        ),
      15000,
    ),
  );
}

let code = 0;
try {
  await twoEngines('desktop-remote-html-preview', previewOnSecondEngine, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
