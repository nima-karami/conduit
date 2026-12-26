/**
 * Go to Definition while Monaco replaces its TypeScript worker, as it does each time a project's
 * compiler options arrive: the jump lands, and "Resolving…" never stays.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGotoFixture } from '../../fixtures/goto/build-fixture.mjs';
import {
  awaitNav,
  landed,
  observe,
  openDoc,
  placeCursor,
  readNavSeq,
  tapIndex,
  waitForIndexReady,
} from '../../goto-matrix.mjs';
import { assert, openSession, runScenario } from '../../harness.mjs';

runScenario('goto-worker-replaced', async ({ app, page, log }) => {
  const { root } = buildGotoFixture(mkdtempSync(join(tmpdir(), 'goto-fx-replaced-')), {
    capFiller: true,
  });
  await tapIndex(page);
  const sid = await openSession(page, { path: root });
  await waitForIndexReady(page, log, root);
  const file = join(root, 'zzz-cap-consumer.ts');
  // Milliseconds after F12: while the worker is handed over, while it answers, and several times.
  for (const delays of [[0], [5], [40], [0, 5, 10, 20, 40, 80]]) {
    await openDoc(app, page, sid, file);
    await placeCursor(page, file, 'markerR34BeyondCap', 1);
    const seq = await readNavSeq(page);
    await page.evaluate((delays) => {
      const defaults = window.monaco.languages.typescript.typescriptDefaults;
      const change = () => defaults.setCompilerOptions({ ...defaults.getCompilerOptions() });
      const onKey = () => {
        for (const ms of delays) setTimeout(change, ms);
      };
      window.addEventListener('keydown', onKey, { once: true, capture: true });
    }, delays);
    await page.keyboard.press('F12');
    await awaitNav(page, seq);
    assert(
      landed(await observe(page), 'zzz-cap-target.ts', 'markerR34BeyondCap'),
      `the jump never landed with the worker replaced after ${delays.join(', ')} ms`,
    );
  }
});
