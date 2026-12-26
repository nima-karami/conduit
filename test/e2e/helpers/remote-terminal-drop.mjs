import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { phase, pollUntil, REPO } from '../harness.mjs';
import { observeTerminals } from './people.mjs';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
export const title = 'Remote image receiver';

export async function drop(page, shell) {
  phase(`${shell} drops files into the second Engine terminal`);
  await observeTerminals(page);
  const rows = page.getByRole('region', { name: 'Agents', exact: true }).getByRole('treeitem');
  try {
    await rows.filter({ hasText: title }).click();
  } catch (error) {
    await page.screenshot({
      path: join(REPO, '.autoloop', 'scratch', 'remote-image-paste-browser.png'),
    });
    console.error('Visible agent rows', await rows.filter({ visible: true }).allTextContents());
    throw error;
  }
  const pane = page.locator('.termpane:visible').first();
  await pane.locator('.xterm').waitFor({ state: 'visible' });
  await page.waitForFunction(() =>
    Object.values(window.__terms ?? {}).some((term) =>
      Array.from({ length: term.buffer.active.length }, (_, i) =>
        term.buffer.active.getLine(i)?.translateToString(true),
      ).some((line) => line?.includes('E2E-READY')),
    ),
  );
  const take = page.getByRole('button', { name: 'Take control', exact: true });
  if (await take.isVisible()) {
    await take.click();
    await take.waitFor({ state: 'hidden' });
  }
  const transfer = await page.evaluateHandle((base64) => {
    const data = new DataTransfer();
    data.items.add(
      new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'fixture.png', {
        type: 'image/png',
      }),
    );
    data.items.add(
      new File(['text from the viewing device'], "notes 'draft'.txt", { type: 'text/plain' }),
    );
    data.items.add(
      new File([Uint8Array.of(0, 255, 4, 192)], 'payload.bin', {
        type: 'application/octet-stream',
      }),
    );
    return data;
  }, png);
  try {
    await pane.dispatchEvent('drop', { dataTransfer: transfer });
  } finally {
    await transfer.dispose();
  }
  const path = await pollUntil(
    () =>
      page.evaluate(() => {
        for (const term of Object.values(window.__terms ?? {})) {
          const buffer = term.buffer.active;
          const text = Array.from(
            { length: buffer.length },
            (_, i) => buffer.getLine(i)?.translateToString(true) ?? '',
          ).join('');
          // A Windows path starts at its drive and may hold spaces inside the quotes around it.
          const paths = [
            ...text.matchAll(
              /(?:\/[^\s'"]*|[A-Za-z]:\\[^'"]*?)conduit-images-[a-z0-9]+[\\/]batch-[A-Za-z0-9]+[\\/]fixture\.png/g,
            ),
          ];
          if (paths.length) return paths.at(-1)[0];
        }
        return null;
      }),
    15000,
  );
  assert(
    path,
    `${shell} did not echo a staged image path. Alerts: ${(await page.getByRole('alert').allTextContents()).join(' / ')}`,
  );
  assert.deepEqual(readFileSync(path), Buffer.from(png, 'base64'));
  const note = join(dirname(path), "notes 'draft'.txt");
  const binary = join(dirname(path), 'payload.bin');
  assert.equal(readFileSync(note, 'utf8'), 'text from the viewing device');
  assert.deepEqual(readFileSync(binary), Buffer.from([0, 255, 4, 192]));
  // A POSIX shell has to close its quotes around each quote in a name; Windows wraps in double quotes.
  const quoted = process.platform === 'win32' ? "notes 'draft'.txt" : "notes '\\''draft'\\''.txt";
  await page.waitForFunction(
    (name) =>
      Object.values(window.__terms ?? {}).some((term) => {
        const buffer = term.buffer.active;
        const text = Array.from(
          { length: buffer.length },
          (_, i) => buffer.getLine(i)?.translateToString(true) ?? '',
        ).join('');
        return text.includes('payload.bin') && text.includes(name);
      }),
    quoted,
  );
  return [path, note, binary];
}
