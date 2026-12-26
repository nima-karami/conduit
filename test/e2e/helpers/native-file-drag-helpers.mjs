import { assert } from '../harness.mjs';
import { waitFor } from './auto-save-helpers.mjs';

export async function nativeDropPoint(locator, { x = 0.5, y = 0.5 } = {}) {
  await locator.waitFor({ state: 'visible' });
  const box = await locator.boundingBox();
  assert(box, 'drag target has an on-screen box');
  return { x: box.x + box.width * x, y: box.y + box.height * y };
}

export async function startFilesDrag(page, source, paths) {
  const previous = await page.evaluate(() => {
    if (!window.__nativeDragStarts) {
      window.__nativeDragStarts = [];
      window.agentDeck.subscribe((msg) => {
        if (msg.type === 'fs:nativeDragState' && msg.phase === 'started') {
          window.__nativeDragStarts.push(msg.paths);
        }
      });
    }
    return window.__nativeDragStarts.length;
  });
  await source.scrollIntoViewIfNeeded();
  let candidate;
  let dragStart;
  await waitFor(async () => {
    const box = await source.boundingBox({ timeout: 1000 });
    if (!box) {
      candidate = undefined;
      return false;
    }
    const measuredAt = performance.now();
    const key = JSON.stringify(box);
    if (candidate?.key !== key) {
      candidate = { key, measuredAt };
      return false;
    }
    if (measuredAt - candidate.measuredAt < 150) return false;

    const point = { x: box.x + box.width * 0.3, y: box.y + box.height / 2 };
    await page.mouse.move(point.x, point.y);
    // A tree refresh can shift rows even after Playwright has measured the source.
    const hitsSource = await source.evaluate(
      (row, { x, y }) => row.contains(document.elementFromPoint(x, y)),
      point,
      { timeout: 1000 },
    );
    if (!hitsSource) {
      candidate = undefined;
      return false;
    }
    dragStart = { point, box };
    return true;
  }, 'a stable drag source under the pointer');
  const { point, box } = dragStart;
  await page.mouse.down();
  try {
    await page.mouse.move(point.x - 24, point.y, { steps: 6 });
    await waitFor(
      () => page.evaluate((n) => window.__nativeDragStarts.length > n, previous),
      'a real Files-row drag reached the native host',
    );
  } finally {
    // The real OS drag consumes release. In the probe, release outside the source to avoid a click.
    await page.mouse.move(box.x - 4, point.y);
    await page.mouse.up();
  }
  const accepted = await page.evaluate((n) => window.__nativeDragStarts[n], previous);
  assert(
    JSON.stringify([...accepted].sort()) === JSON.stringify([...paths].sort()),
    `validated drag paths: ${JSON.stringify(accepted)}`,
  );
}

// Chromium's file chooser gives the drop real File objects whose paths Electron can resolve.
// Only the OS negotiation is omitted. The renderer still hit-tests and runs its drop handlers.
export async function dropNativeFiles(page, files, point, { ctrl = false, during } = {}) {
  const id = 'conduit-e2e-file-drop';
  await page.evaluate((id) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    input.id = id;
    document.body.append(input);
  }, id);
  const input = page.locator(`#${id}`);
  try {
    await input.setInputFiles(files);
    const send = (type) =>
      input.evaluate(
        (input, { point, ctrl, type, files }) => {
          const dataTransfer = new DataTransfer();
          for (const file of input.files) dataTransfer.items.add(file);
          const tracked = Array.from(dataTransfer.files, (file) =>
            window.agentDeck.getPathForFile(file),
          );
          if (tracked.length !== files.length || tracked.some((path, i) => path !== files[i])) {
            throw new Error(`file drop lost backing paths: ${JSON.stringify(tracked)}`);
          }
          const target = document.elementFromPoint(point.x, point.y);
          if (!target) throw new Error('no on-screen drop target');
          target.dispatchEvent(
            new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: point.x,
              clientY: point.y,
              ctrlKey: ctrl,
              dataTransfer,
            }),
          );
        },
        { point, ctrl, type, files },
      );
    await send('dragover');
    if ((await during?.()) !== false) await send('drop');
  } finally {
    await input.evaluate((element) => element.remove());
  }
}

export async function dragFilesTo(page, source, target, paths, options) {
  await startFilesDrag(page, source, paths);
  await dropNativeFiles(page, paths, await nativeDropPoint(target), options);
}
