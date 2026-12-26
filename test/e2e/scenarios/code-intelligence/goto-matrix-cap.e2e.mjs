/**
 * Go to Definition flow matrix — the index cap and the indexing window
 * (docs/specs/archive/2026-08-21-goto-definition-flows.md rows 34 and 45).
 *
 * Isolated from the rest of the matrix on purpose: the only way to exercise the 5000-file cap
 * is to build a project that exceeds it, and the alphabetical truncation would then push every
 * OTHER row's fixture out of the index.
 *
 * Run: node test/e2e/run-smoke.mjs goto-matrix-cap
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGotoFixture } from '../../fixtures/goto/build-fixture.mjs';
import {
  awaitNav,
  clearTransients,
  createMatrix,
  describe,
  landed,
  openDoc,
  placeCursor,
  readNavSeq,
  tapIndex,
  trigger,
  waitForIndexReady,
  waitForIndexStarted,
} from '../../goto-matrix.mjs';
import { openSession, runScenario } from '../../harness.mjs';

runScenario('goto-matrix-cap', async ({ app, page, log }) => {
  const base = mkdtempSync(join(tmpdir(), 'goto-fx-cap-'));
  const t0 = Date.now();
  const { root } = buildGotoFixture(base, { capFiller: true });
  log(`fixture (with cap filler) built in ${((Date.now() - t0) / 1000).toFixed(1)}s at ${root}`);

  await tapIndex(page);
  const sid = await openSession(page, { path: root });

  const m = createMatrix('cap', log);
  const f = (rel) => join(root, rel);

  // 45 — the pre-deadline window: with >5000 files the stream is still running while the
  // first navigation is asked for.
  const preIndexNav = await readNavSeq(page);
  await m.row(
    '45',
    { flow: 'navigation while indexing', trigger: 'f12', current: '✅', target: '✅' },
    async () => {
      // Everything expensive happens BEFORE the stream starts: indexing is deferred 1.5 s past
      // the session open and then finishes in a couple of seconds, so opening the file at that
      // point would consume the whole pre-deadline window this row exists to observe.
      await openDoc(app, page, sid, f('zzz-cap-consumer.ts'));
      await placeCursor(page, f('zzz-cap-consumer.ts'), 'markerR34BeyondCap', 1);
      await waitForIndexStarted(page);
      const { after } = await trigger(page, 'f12');
      const stillIndexing = await page.evaluate(() => window.__idx?.done !== true);
      // At the cursor, where the user is looking — and carrying the progress, not the
      // "isn't indexed" verdict only a COMPLETED index earns.
      const told = /^Still indexing this project \(\d+ of \d+ files\)\./.test(after.overlay);
      // Or it simply WORKS: with on-demand resolution a mid-stream miss is resolved host-side
      // and the navigation lands — the other half of this row's spec target ("still indexing
      // (N of M)" PLUS "resolving <pkg>…"). Both are honest; what this row rules out is
      // silence, and a "no definition" verdict an unfinished index has not earned.
      const resolved = landed(after, 'zzz-cap-target.ts', 'markerR34BeyondCap');
      return {
        pass: told || resolved,
        inconclusive: !stillIndexing && !told && !resolved,
        observed: `${stillIndexing ? 'index still streaming' : 'index completed before the nav ran'} · ${told ? 'told progress' : 'resolved on demand'} · ${describe(after)}`,
      };
    },
  );

  await waitForIndexReady(page, log, root);
  // The previous on-demand navigation can still land after the index finishes.
  await page.waitForFunction(() => document.documentElement.dataset.navState !== 'running');
  await awaitNav(page, preIndexNav);

  await m.row(
    '34',
    { flow: 'file beyond the 5000-file cap', trigger: 'menu', current: '❌', target: '✅' },
    async () => {
      await clearTransients(page);
      await openDoc(app, page, sid, f('zzz-cap-consumer.ts'));
      await placeCursor(page, f('zzz-cap-consumer.ts'), 'markerR34BeyondCap', 1);
      const { after } = await trigger(page, 'menu');
      const indexed = await page.evaluate(() =>
        Object.keys(
          window.monaco.languages.typescript.typescriptDefaults.getExtraLibs() ?? {},
        ).filter((k) => k.endsWith('zzz-cap-target.ts')),
      );
      // The LANDING is what this row asserts, and it stays red until the on-demand resolver
      // lands (contract 1). Contract 5 owns only the other half — the cap must stop being
      // invisible — so the count the renderer holds is recorded next to the message.
      const idx = await page.evaluate(() => window.__idx);
      return {
        pass: landed(after, 'zzz-cap-target.ts', 'markerR34BeyondCap'),
        observed: `target ${indexed.length ? 'IS' : 'is NOT'} in extraLibs · renderer sees ${idx.capped} capped · ${describe(after)} · full«${after.overlay}»`,
      };
    },
  );

  m.finish();
});
