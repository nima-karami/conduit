import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pollUntil, profileDir, showRightView } from '../harness.mjs';
import { ECHO_AGENT } from './net-helpers.mjs';

export async function prepareDownload({ peer, directory }) {
  const title = 'Download fixture';
  const large = 'sample.bin';
  const html = 'Résumé 日本語.html';
  const header = Buffer.alloc(32 * 1024 * 1024, 0x62);
  header[0] = 0;
  header[180 * 1024] = 0xff;
  header[header.length - 1] = 7;
  const samples = new Map([
    [large, header],
    [html, Buffer.from('<!doctype html><meta charset=utf-8><p>Saved bytes 日本語</p>')],
  ]);
  for (const [name, bytes] of samples) writeFileSync(join(peer.work, name), bytes);
  const made = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: title,
  });
  assert((await peer.c2.call('sessions.start', { sessionId: made.sessionId })).ok);
  assert(
    await pollUntil(
      async () => (await directory()).sessions.some((s) => s.session === made.sessionId),
      30000,
    ),
  );
  const destination = join(profileDir('file-download-destination'), 'saved');
  mkdirSync(destination);
  return { title, large, html, samples, destination };
}

const stagedSizes = (page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('conduit-downloads').catch(() => null);
    const sizes = [];
    if (dir) for await (const handle of dir.values()) sizes.push((await handle.getFile()).size);
    return sizes;
  });

export async function runDownloads(page, fixture, waiting) {
  const { title, large, html, samples, destination } = fixture;
  await page.evaluate(() => {
    window.__terms = {};
  });
  const nav = page.getByRole('navigation', { name: 'Dashboard', exact: true });
  if (!(await nav.isVisible()))
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await nav.getByRole('button', { name: /^Agents\b/ }).click();
  await page
    .getByRole('region', { name: 'Agents', exact: true })
    .getByRole('treeitem')
    .filter({ hasText: title })
    .click();
  await showRightView(page, 'files');
  await page.waitForFunction(() =>
    Object.values(window.__terms ?? {}).some((term) => {
      const lines = term.buffer.active;
      return Array.from({ length: lines.length }, (_, i) => lines.getLine(i)?.translateToString())
        .join(' ')
        .includes('E2E-READY');
    }),
  );
  const pageUrl = page.url();
  for (const name of [large, html]) {
    const file = join(destination, name);
    await page
      .locator('.filerow__name')
      .filter({ hasText: name })
      .first()
      .click({ button: 'right' });
    const menu = page.getByRole('menu');
    assert.equal(
      await menu.getByRole('menuitem', { name: 'Open externally', exact: true }).count(),
      0,
    );
    assert.equal(await menu.getByRole('menuitem', { name: 'Open with…', exact: true }).count(), 0);
    await menu.getByRole('menuitem', { name: 'Download', exact: true }).click();
    if (name === large) {
      await waiting(page);
      assert(!existsSync(file), 'the download is still in progress');
      await page.locator('.xterm:visible').first().click();
      await page.keyboard.insertText('during-download');
      await page.waitForFunction(() =>
        Object.values(window.__terms ?? {}).some((term) => {
          const lines = term.buffer.active;
          return Array.from({ length: lines.length }, (_, i) =>
            lines.getLine(i)?.translateToString(),
          )
            .join(' ')
            .includes('ECHO:during-download');
        }),
      );
      assert(!existsSync(file), 'the terminal echoed before the download finished');
    }
    const expected = samples.get(name);
    // A transfer the app gave up on and a finished file this check missed need different fixes, so
    // the failure says which.
    const refusal = page.getByText(/Couldn't download|changed while downloading/);
    let refused;
    const arrived = await pollUntil(async () => {
      if (existsSync(file) && statSync(file).size === expected.length) return true;
      if (await refusal.count()) refused = await refusal.first().innerText();
      return refused !== undefined;
    }, 60000);
    assert.equal(refused, undefined, `${name} was not downloaded`);
    assert(
      arrived,
      `${name} arrived with its full size: ${JSON.stringify({
        saved: readdirSync(destination).map((n) => [n, statSync(join(destination, n)).size]),
        staged: await stagedSizes(page),
      })}`,
    );
    assert(readFileSync(file).equals(expected), `${name} was saved byte for byte`);
    assert.equal(page.url(), pageUrl, 'the download did not navigate the app');
  }
}
